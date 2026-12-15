use chrono::{DateTime, Duration, Utc};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct Candle {
    pub close: f64,
    pub volume: f64,
}

pub type AlignedCandles = HashMap<(String, String), (Option<Candle>, Option<Candle>)>;

pub fn insert_aligned_leg(
    aligned: &mut AlignedCandles,
    pair_id: &str,
    minute: &str,
    is_spot: bool,
    candle: Candle,
) -> bool {
    let entry = aligned
        .entry((pair_id.to_string(), minute.to_string()))
        .or_insert((None, None));
    let slot = if is_spot { &mut entry.0 } else { &mut entry.1 };
    if slot.is_some() {
        false
    } else {
        *slot = Some(candle);
        true
    }
}

/// A price observation with the time at which it became available to analysis.
#[derive(Debug, Clone, PartialEq)]
pub struct PriceObservation {
    pub observed_at: DateTime<Utc>,
    pub price: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListingStatus {
    Listed,
    OutsideListingPeriod,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartitionStatus {
    Available,
    Missing,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActivityStatus {
    Active,
    Inactive,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QualityStatus {
    Resolved,
    UnresolvedIssue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlignmentStatus {
    Observed,
    Inactive,
    MissingPartition,
    OutsideListingPeriod,
    Stale,
    UnresolvedQualityIssue,
}

impl AlignmentStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Observed => "observed",
            Self::Inactive => "inactive",
            Self::MissingPartition => "missing_partition",
            Self::OutsideListingPeriod => "outside_listing_period",
            Self::Stale => "stale",
            Self::UnresolvedQualityIssue => "unresolved_quality_issue",
        }
    }
}

/// Inputs needed to distinguish a true inactive interval from missing or uncertain data.
#[derive(Debug, Clone, Copy)]
pub struct LegContext<'a> {
    pub observations: &'a [PriceObservation],
    pub listing: ListingStatus,
    pub partition: PartitionStatus,
    pub activity: ActivityStatus,
    pub quality: QualityStatus,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AlignedLeg {
    pub price: Option<f64>,
    pub observed_at: Option<DateTime<Utc>>,
    pub age_seconds: Option<f64>,
    pub status: AlignmentStatus,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AsOfAlignment {
    pub evaluated_at: DateTime<Utc>,
    pub spot: AlignedLeg,
    pub perpetual: AlignedLeg,
    /// Signed delta: perpetual observation time minus spot observation time.
    /// A positive value means the perpetual observation is newer.
    pub inter_leg_timestamp_difference_seconds: Option<f64>,
    pub status: AlignmentStatus,
}

/// Parse preset or custom positive max-age values such as `15s`, `30s`, `1m`, `5m`, `45s`, or `2h`.
/// The one-day ceiling keeps every as-of search bounded in time.
pub fn parse_max_staleness(value: &str) -> Result<Duration, String> {
    let preset = match value {
        "15s" => Some(15),
        "30s" => Some(30),
        "1m" => Some(60),
        "5m" => Some(300),
        _ => None,
    };
    let seconds = if let Some(seconds) = preset {
        seconds
    } else {
        let split_at = value
            .find(|character: char| !character.is_ascii_digit())
            .ok_or_else(|| "custom max staleness requires s, m, or h units".to_string())?;
        let (amount, unit) = value.split_at(split_at);
        let amount: i64 = amount
            .parse()
            .map_err(|_| "custom max staleness must be a positive integer".to_string())?;
        let multiplier = match unit {
            "s" => 1,
            "m" => 60,
            "h" => 3600,
            _ => return Err("custom max staleness unit must be s, m, or h".to_string()),
        };
        amount
            .checked_mul(multiplier)
            .ok_or_else(|| "custom max staleness is too large".to_string())?
    };
    if !(1..=86_400).contains(&seconds) {
        return Err("max staleness must be between 1 second and 24 hours".to_string());
    }
    Ok(Duration::seconds(seconds))
}

/// Backward-only as-of join for spot and perpetual observations.
/// Future observations are ignored, and a leg older than `max_staleness` is not carried forward.
pub fn align_backward_asof(
    evaluated_at: DateTime<Utc>,
    spot: LegContext<'_>,
    perpetual: LegContext<'_>,
    max_staleness: Duration,
) -> Result<AsOfAlignment, String> {
    if max_staleness <= Duration::zero() || max_staleness > Duration::hours(24) {
        return Err("max staleness must be positive and no greater than 24 hours".to_string());
    }
    let spot = align_leg(evaluated_at, spot, max_staleness);
    let perpetual = align_leg(evaluated_at, perpetual, max_staleness);
    let inter_leg_timestamp_difference_seconds = match (spot.observed_at, perpetual.observed_at) {
        (Some(spot_at), Some(perpetual_at)) => {
            Some((perpetual_at - spot_at).num_milliseconds() as f64 / 1_000.0)
        }
        _ => None,
    };
    let status = if spot.status == AlignmentStatus::Observed
        && perpetual.status == AlignmentStatus::Observed
    {
        AlignmentStatus::Observed
    } else {
        classify_pair_status(spot.status, perpetual.status)
    };
    Ok(AsOfAlignment {
        evaluated_at,
        spot,
        perpetual,
        inter_leg_timestamp_difference_seconds,
        status,
    })
}

fn align_leg(
    evaluated_at: DateTime<Utc>,
    context: LegContext<'_>,
    max_staleness: Duration,
) -> AlignedLeg {
    let status = if context.listing == ListingStatus::OutsideListingPeriod {
        Some(AlignmentStatus::OutsideListingPeriod)
    } else if context.partition == PartitionStatus::Missing {
        Some(AlignmentStatus::MissingPartition)
    } else if context.quality == QualityStatus::UnresolvedIssue {
        Some(AlignmentStatus::UnresolvedQualityIssue)
    } else {
        None
    };
    if let Some(status) = status {
        return unavailable_leg(status);
    }

    let latest = context
        .observations
        .iter()
        .filter(|observation| observation.observed_at <= evaluated_at)
        .max_by_key(|observation| observation.observed_at);
    let Some(latest) = latest else {
        let status = if context.activity == ActivityStatus::Inactive {
            AlignmentStatus::Inactive
        } else {
            // Unknown absence causes stay visible instead of being represented as zero or inactivity.
            AlignmentStatus::UnresolvedQualityIssue
        };
        return unavailable_leg(status);
    };
    if !latest.price.is_finite() || latest.price <= 0.0 {
        return unavailable_leg(AlignmentStatus::UnresolvedQualityIssue);
    }
    let age = evaluated_at - latest.observed_at;
    if age > max_staleness {
        return AlignedLeg {
            price: None,
            observed_at: Some(latest.observed_at),
            age_seconds: Some(age.num_milliseconds() as f64 / 1_000.0),
            status: AlignmentStatus::Stale,
        };
    }
    AlignedLeg {
        price: Some(latest.price),
        observed_at: Some(latest.observed_at),
        age_seconds: Some(age.num_milliseconds() as f64 / 1_000.0),
        status: AlignmentStatus::Observed,
    }
}

fn unavailable_leg(status: AlignmentStatus) -> AlignedLeg {
    AlignedLeg {
        price: None,
        observed_at: None,
        age_seconds: None,
        status,
    }
}

fn classify_pair_status(spot: AlignmentStatus, perpetual: AlignmentStatus) -> AlignmentStatus {
    // Preserve a deterministic reason when the two legs have different missing-data states.
    for candidate in [
        AlignmentStatus::OutsideListingPeriod,
        AlignmentStatus::MissingPartition,
        AlignmentStatus::UnresolvedQualityIssue,
        AlignmentStatus::Stale,
        AlignmentStatus::Inactive,
    ] {
        if spot == candidate || perpetual == candidate {
            return candidate;
        }
    }
    AlignmentStatus::UnresolvedQualityIssue
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    fn at(value: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(value)
            .unwrap()
            .with_timezone(&Utc)
    }

    fn context(observations: &[PriceObservation]) -> LegContext<'_> {
        LegContext {
            observations,
            listing: ListingStatus::Listed,
            partition: PartitionStatus::Available,
            activity: ActivityStatus::Active,
            quality: QualityStatus::Resolved,
        }
    }

    #[test]
    fn keeps_first_leg_and_flags_duplicate() {
        let mut aligned = AlignedCandles::new();
        assert!(insert_aligned_leg(
            &mut aligned,
            "pair-1",
            "2025-11-18T00:01:00Z",
            true,
            Candle {
                close: 100.0,
                volume: 5.0,
            },
        ));
        assert!(!insert_aligned_leg(
            &mut aligned,
            "pair-1",
            "2025-11-18T00:01:00Z",
            true,
            Candle {
                close: 101.0,
                volume: 6.0,
            },
        ));
        assert_eq!(
            aligned
                .get(&("pair-1".into(), "2025-11-18T00:01:00Z".into()))
                .unwrap()
                .0
                .as_ref()
                .unwrap()
                .close,
            100.0
        );
    }

    #[test]
    fn backward_alignment_ignores_future_prices_and_reports_leg_skew() {
        let spot = [
            PriceObservation {
                observed_at: at("2025-11-18T00:00:00Z"),
                price: 99.0,
            },
            PriceObservation {
                observed_at: at("2025-11-18T00:01:00Z"),
                price: 100.0,
            },
            PriceObservation {
                observed_at: at("2025-11-18T00:03:00Z"),
                price: 999.0,
            },
        ];
        let perpetual = [PriceObservation {
            observed_at: at("2025-11-18T00:01:30Z"),
            price: 101.0,
        }];

        let aligned = align_backward_asof(
            at("2025-11-18T00:02:00Z"),
            context(&spot),
            context(&perpetual),
            Duration::minutes(2),
        )
        .unwrap();

        assert_eq!(aligned.status, AlignmentStatus::Observed);
        assert_eq!(aligned.spot.price, Some(100.0));
        assert_eq!(aligned.perpetual.price, Some(101.0));
        assert_eq!(aligned.inter_leg_timestamp_difference_seconds, Some(30.0));
    }

    #[test]
    fn stale_price_is_not_carried_forward() {
        let observations = [PriceObservation {
            observed_at: at("2025-11-18T00:00:00Z"),
            price: 100.0,
        }];
        let aligned = align_backward_asof(
            at("2025-11-18T00:02:00Z"),
            context(&observations),
            context(&observations),
            Duration::minutes(1),
        )
        .unwrap();

        assert_eq!(aligned.status, AlignmentStatus::Stale);
        assert_eq!(aligned.spot.price, None);
        assert_eq!(aligned.spot.age_seconds, Some(120.0));
    }
}
