use anyhow::{Context, Result};
use chrono::{DateTime, Duration, Utc};
use instrument_registry::Pair;
use price_alignment::AlignedCandles;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct Observation {
    pub minute: String,
    pub pair_id: String,
    pub asset: String,
    pub venue: String,
    pub spot_coin: String,
    pub perp_coin: String,
    pub spot: f64,
    pub perp: f64,
    pub basis: f64,
    pub basis_bps: f64,
    pub spot_volume: f64,
    pub perp_volume: f64,
}

#[derive(Debug, Serialize)]
pub struct Output {
    pub schema_version: u32,
    pub algorithm_version: String,
    pub revision: String,
    pub source: String,
    pub retrieved_at: String,
    pub start_date: String,
    pub end_date: String,
    pub alignment: String,
    pub analytics_config: AnalyticsConfig,
    pub observations: Vec<Observation>,
    pub analytics: Vec<ObservationAnalytics>,
    pub pairs: Vec<Pair>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct ObservationAnalytics {
    pub minute: String,
    pub pair_id: String,
    pub log_basis: f64,
    pub rolling: Vec<RollingMetrics>,
    pub phase: BasisPhase,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct RollingMetrics {
    pub window: String,
    pub window_minutes: i64,
    pub available: bool,
    pub observations: usize,
    pub minimum_observations: usize,
    pub coverage_percent: f64,
    pub mean_basis_bps: Option<f64>,
    pub median_basis_bps: Option<f64>,
    pub stddev_basis_bps: Option<f64>,
    pub p10_basis_bps: Option<f64>,
    pub p90_basis_bps: Option<f64>,
    pub z_score: Option<f64>,
    pub mad_basis_bps: Option<f64>,
    pub return_correlation: Option<f64>,
    pub basis_change_bps: Option<f64>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct BasisPhase {
    pub classification: String,
    pub transition: Option<String>,
    /// Signed change in absolute basis per elapsed minute; positive means expansion.
    pub velocity_bps_per_minute: Option<f64>,
    pub episode_duration_minutes: Option<f64>,
    /// Populated when an observed premium/discount episode returns to near parity.
    pub time_to_normalization_minutes: Option<f64>,
    pub longest_continuous_premium_minutes: f64,
    pub longest_continuous_discount_minutes: f64,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq)]
pub struct AnalyticsConfig {
    pub minimum_coverage_fraction: f64,
    pub near_zero_tolerance_bps: f64,
}

impl Default for AnalyticsConfig {
    fn default() -> Self {
        Self {
            minimum_coverage_fraction: 0.8,
            near_zero_tolerance_bps: 5.0,
        }
    }
}

#[derive(Clone, Copy)]
struct WindowSpec {
    name: &'static str,
    minutes: i64,
}

const WINDOWS: [WindowSpec; 6] = [
    WindowSpec {
        name: "15m",
        minutes: 15,
    },
    WindowSpec {
        name: "1h",
        minutes: 60,
    },
    WindowSpec {
        name: "4h",
        minutes: 240,
    },
    WindowSpec {
        name: "24h",
        minutes: 1_440,
    },
    WindowSpec {
        name: "7d",
        minutes: 10_080,
    },
    WindowSpec {
        name: "30d",
        minutes: 43_200,
    },
];

#[derive(Clone, Copy)]
struct TimedObservation<'a> {
    observation: &'a Observation,
    at: DateTime<Utc>,
}

pub fn build_observations(
    aligned: &AlignedCandles,
    pairs: &[Pair],
) -> Result<(Vec<Observation>, Vec<Pair>)> {
    let mut observations = Vec::new();
    let mut seen = HashMap::<String, usize>::new();

    for ((pair_id, minute), (spot, perp)) in aligned {
        let (Some(spot), Some(perp)) = (spot.as_ref(), perp.as_ref()) else {
            continue;
        };
        if !spot.close.is_finite()
            || spot.close <= 0.0
            || !perp.close.is_finite()
            || perp.close <= 0.0
        {
            continue;
        }
        let pair = pairs
            .iter()
            .find(|p| p.id == *pair_id)
            .context("mapping lookup failed")?;
        let basis = perp.close - spot.close;
        let basis_bps = (perp.close / spot.close - 1.0) * 10_000.0;
        if !basis.is_finite() || !basis_bps.is_finite() {
            continue;
        }
        *seen.entry(pair_id.clone()).or_default() += 1;
        observations.push(Observation {
            minute: minute.clone(),
            pair_id: pair_id.clone(),
            asset: pair.asset.clone(),
            venue: pair.venue.clone(),
            spot_coin: pair.spot.clone(),
            perp_coin: pair.perp.clone(),
            spot: spot.close,
            perp: perp.close,
            basis,
            basis_bps,
            spot_volume: spot.volume,
            perp_volume: perp.volume,
        });
    }

    observations.sort_by(|a, b| a.minute.cmp(&b.minute).then(a.pair_id.cmp(&b.pair_id)));
    let observed_pairs: Vec<Pair> = pairs
        .iter()
        .filter(|p| seen.contains_key(&p.id))
        .cloned()
        .collect();

    Ok((observations, observed_pairs))
}

/// Calculates log basis, time-windowed statistics, and sequential basis phases.
/// Rolling windows use observations strictly before the evaluated candle close.
pub fn build_analytics(
    observations: &[Observation],
    config: AnalyticsConfig,
) -> Result<Vec<ObservationAnalytics>> {
    if !config.minimum_coverage_fraction.is_finite()
        || !(0.0..=1.0).contains(&config.minimum_coverage_fraction)
        || config.minimum_coverage_fraction == 0.0
        || !config.near_zero_tolerance_bps.is_finite()
        || config.near_zero_tolerance_bps < 0.0
    {
        anyhow::bail!(
            "analytics coverage must be in (0, 1] and near-zero tolerance must be nonnegative and finite"
        );
    }

    let mut by_pair = HashMap::<String, Vec<TimedObservation<'_>>>::new();
    for observation in observations {
        if !observation.spot.is_finite()
            || observation.spot <= 0.0
            || !observation.perp.is_finite()
            || observation.perp <= 0.0
            || !observation.basis_bps.is_finite()
        {
            anyhow::bail!(
                "invalid price or basis in analytics input for pair {}",
                observation.pair_id
            );
        }
        let at = DateTime::parse_from_rfc3339(&observation.minute)
            .with_context(|| format!("invalid analytics timestamp {}", observation.minute))?
            .with_timezone(&Utc);
        by_pair
            .entry(observation.pair_id.clone())
            .or_default()
            .push(TimedObservation { observation, at });
    }

    let mut result = Vec::with_capacity(observations.len());
    for (pair_id, mut rows) in by_pair {
        rows.sort_by_key(|row| row.at);
        let mut left = [0usize; WINDOWS.len()];
        let mut longest_premium = 0.0_f64;
        let mut longest_discount = 0.0_f64;
        let mut active_phase: Option<(&'static str, DateTime<Utc>)> = None;

        for index in 0..rows.len() {
            let current = rows[index];
            let mut previous_end = index;
            while previous_end > 0 && rows[previous_end - 1].at >= current.at {
                previous_end -= 1;
            }
            let previous = previous_end.checked_sub(1).map(|i| rows[i]);
            let previous_consecutive =
                previous.filter(|p| current.at - p.at == Duration::minutes(1));
            let analytics_basis = current.observation.basis_bps;
            let log_basis = (current.observation.perp / current.observation.spot).ln();
            let mut rolling = Vec::with_capacity(WINDOWS.len());

            for (window_index, window) in WINDOWS.iter().enumerate() {
                let lower_bound = current.at - Duration::minutes(window.minutes);
                while left[window_index] < previous_end && rows[left[window_index]].at < lower_bound
                {
                    left[window_index] += 1;
                }
                let window_rows = &rows[left[window_index]..previous_end];
                rolling.push(calculate_rolling_metrics(
                    window,
                    window_rows,
                    current.observation,
                    previous_consecutive.map(|p| p.observation),
                    config.minimum_coverage_fraction,
                ));
            }

            let classification = phase_class(analytics_basis, config.near_zero_tolerance_bps);
            let mut transition = None;
            let mut velocity = None;
            let mut time_to_normalization = None;
            if let Some(previous) = previous_consecutive {
                let elapsed = (current.at - previous.at).num_seconds() as f64 / 60.0;
                let absolute_change = analytics_basis.abs() - previous.observation.basis_bps.abs();
                velocity = Some(absolute_change / elapsed);
                transition = phase_transition(
                    phase_class(
                        previous.observation.basis_bps,
                        config.near_zero_tolerance_bps,
                    ),
                    classification,
                    absolute_change,
                );
                if classification == "near_parity" {
                    if let Some((_, start)) = active_phase {
                        time_to_normalization =
                            Some((current.at - start).num_seconds() as f64 / 60.0);
                    }
                }
            }

            let episode_duration = match classification {
                "premium" | "discount" => {
                    let start = match (active_phase, previous_consecutive) {
                        (Some((phase, start)), Some(_)) if phase == classification => start,
                        _ => current.at,
                    };
                    active_phase = Some((classification, start));
                    let elapsed = (current.at - start).num_seconds() as f64 / 60.0 + 1.0;
                    if classification == "premium" {
                        longest_premium = longest_premium.max(elapsed);
                    } else {
                        longest_discount = longest_discount.max(elapsed);
                    }
                    Some(elapsed)
                }
                _ => {
                    active_phase = None;
                    None
                }
            };

            result.push(ObservationAnalytics {
                minute: current.observation.minute.clone(),
                pair_id: pair_id.clone(),
                log_basis,
                rolling,
                phase: BasisPhase {
                    classification: classification.to_string(),
                    transition: transition.map(str::to_string),
                    velocity_bps_per_minute: velocity,
                    episode_duration_minutes: episode_duration,
                    time_to_normalization_minutes: time_to_normalization,
                    longest_continuous_premium_minutes: longest_premium,
                    longest_continuous_discount_minutes: longest_discount,
                },
            });
        }
    }

    result.sort_by(|a, b| a.minute.cmp(&b.minute).then(a.pair_id.cmp(&b.pair_id)));
    Ok(result)
}

fn calculate_rolling_metrics(
    window: &WindowSpec,
    rows: &[TimedObservation<'_>],
    current: &Observation,
    previous: Option<&Observation>,
    minimum_coverage_fraction: f64,
) -> RollingMetrics {
    let expected_count = window.minutes as f64 * minimum_coverage_fraction;
    let minimum_observations = expected_count.ceil() as usize;
    let coverage = match (rows.first(), rows.last()) {
        (Some(first), Some(last)) => {
            let covered = (last.at - first.at + Duration::minutes(1)).num_seconds() as f64 / 60.0;
            (covered.min(window.minutes as f64) / window.minutes as f64 * 100.0).max(0.0)
        }
        _ => 0.0,
    };
    let available = rows.len() >= minimum_observations
        && coverage / 100.0 + f64::EPSILON >= minimum_coverage_fraction;
    let basis_change = previous.map(|row| current.basis_bps - row.basis_bps);
    if !available {
        return empty_rolling_metrics(
            window,
            rows.len(),
            minimum_observations,
            coverage,
            basis_change,
        );
    }

    let mut basis: Vec<f64> = rows.iter().map(|row| row.observation.basis_bps).collect();
    basis.sort_by(f64::total_cmp);
    let count = basis.len() as f64;
    let mean = basis.iter().sum::<f64>() / count;
    let variance = basis
        .iter()
        .map(|value| (value - mean).powi(2))
        .sum::<f64>()
        / count;
    let stddev = variance.sqrt();
    let median = quantile(&basis, 0.5);
    let mut deviations: Vec<f64> = basis.iter().map(|value| (value - median).abs()).collect();
    deviations.sort_by(f64::total_cmp);
    let z_score = (stddev > 0.0).then_some((current.basis_bps - mean) / stddev);
    RollingMetrics {
        window: window.name.to_string(),
        window_minutes: window.minutes,
        available,
        observations: rows.len(),
        minimum_observations,
        coverage_percent: coverage,
        mean_basis_bps: Some(mean),
        median_basis_bps: Some(median),
        stddev_basis_bps: Some(stddev),
        p10_basis_bps: Some(quantile(&basis, 0.1)),
        p90_basis_bps: Some(quantile(&basis, 0.9)),
        z_score,
        mad_basis_bps: Some(quantile(&deviations, 0.5)),
        return_correlation: return_correlation(rows),
        basis_change_bps: basis_change,
    }
}

fn empty_rolling_metrics(
    window: &WindowSpec,
    observations: usize,
    minimum_observations: usize,
    coverage_percent: f64,
    basis_change_bps: Option<f64>,
) -> RollingMetrics {
    RollingMetrics {
        window: window.name.to_string(),
        window_minutes: window.minutes,
        available: false,
        observations,
        minimum_observations,
        coverage_percent,
        mean_basis_bps: None,
        median_basis_bps: None,
        stddev_basis_bps: None,
        p10_basis_bps: None,
        p90_basis_bps: None,
        z_score: None,
        mad_basis_bps: None,
        return_correlation: None,
        basis_change_bps,
    }
}

fn quantile(sorted: &[f64], fraction: f64) -> f64 {
    let index = ((sorted.len() as f64 * fraction).ceil() as usize).saturating_sub(1);
    sorted[index.min(sorted.len() - 1)]
}

fn return_correlation(rows: &[TimedObservation<'_>]) -> Option<f64> {
    let mut spot_returns = Vec::new();
    let mut perp_returns = Vec::new();
    for pair in rows.windows(2) {
        if pair[1].at - pair[0].at != Duration::minutes(1) {
            continue;
        }
        let spot_return = pair[1].observation.spot / pair[0].observation.spot - 1.0;
        let perp_return = pair[1].observation.perp / pair[0].observation.perp - 1.0;
        if spot_return.is_finite() && perp_return.is_finite() {
            spot_returns.push(spot_return);
            perp_returns.push(perp_return);
        }
    }
    if spot_returns.len() < 2 {
        return None;
    }
    let spot_mean = spot_returns.iter().sum::<f64>() / spot_returns.len() as f64;
    let perp_mean = perp_returns.iter().sum::<f64>() / perp_returns.len() as f64;
    let covariance = spot_returns
        .iter()
        .zip(&perp_returns)
        .map(|(spot, perp)| (spot - spot_mean) * (perp - perp_mean))
        .sum::<f64>();
    let spot_variance = spot_returns
        .iter()
        .map(|value| (value - spot_mean).powi(2))
        .sum::<f64>();
    let perp_variance = perp_returns
        .iter()
        .map(|value| (value - perp_mean).powi(2))
        .sum::<f64>();
    let denominator = (spot_variance * perp_variance).sqrt();
    (denominator > 0.0).then_some((covariance / denominator).clamp(-1.0, 1.0))
}

fn phase_class(basis_bps: f64, near_zero_tolerance_bps: f64) -> &'static str {
    if basis_bps.abs() <= near_zero_tolerance_bps {
        "near_parity"
    } else if basis_bps > 0.0 {
        "premium"
    } else {
        "discount"
    }
}

fn phase_transition(previous: &str, current: &str, absolute_change: f64) -> Option<&'static str> {
    match (previous, current) {
        ("premium", "discount") => Some("positive_to_negative"),
        ("discount", "premium") => Some("negative_to_positive"),
        ("premium", "near_parity") => Some("premium_to_near_parity"),
        ("discount", "near_parity") => Some("discount_to_near_parity"),
        ("near_parity", "premium") => Some("near_parity_to_premium"),
        ("near_parity", "discount") => Some("near_parity_to_discount"),
        ("premium", "premium") if absolute_change > 0.0 => Some("premium_expansion"),
        ("premium", "premium") if absolute_change < 0.0 => Some("premium_contraction"),
        ("discount", "discount") if absolute_change > 0.0 => Some("discount_expansion"),
        ("discount", "discount") if absolute_change < 0.0 => Some("discount_contraction"),
        ("premium" | "discount" | "near_parity", "premium" | "discount" | "near_parity") => {
            Some("stable")
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use price_alignment::Candle;

    fn observation(minute: &str, basis_bps: f64) -> Observation {
        let spot = 100.0;
        let perp = spot * (1.0 + basis_bps / 10_000.0);
        Observation {
            minute: minute.into(),
            pair_id: "p1".into(),
            asset: "HYPE".into(),
            venue: "hyperliquid".into(),
            spot_coin: "@107".into(),
            perp_coin: "HYPE".into(),
            spot,
            perp,
            basis: perp - spot,
            basis_bps,
            spot_volume: 1.0,
            perp_volume: 1.0,
        }
    }

    #[test]
    fn basis_sign_and_units() {
        let pairs = vec![Pair {
            id: "p1".into(),
            asset: "HYPE".into(),
            spot: "@107".into(),
            perp: "HYPE".into(),
            venue: "hyperliquid".into(),
            quote: "USDC".into(),
            status: "accepted".into(),
        }];
        let mut aligned = AlignedCandles::new();
        aligned.insert(
            ("p1".into(), "2025-11-18T00:01:00Z".into()),
            (
                Some(Candle {
                    close: 100.0,
                    volume: 10.0,
                }),
                Some(Candle {
                    close: 101.0,
                    volume: 20.0,
                }),
            ),
        );
        aligned.insert(
            ("p1".into(), "2025-11-18T00:02:00Z".into()),
            (
                Some(Candle {
                    close: 100.0,
                    volume: 5.0,
                }),
                Some(Candle {
                    close: 99.0,
                    volume: 8.0,
                }),
            ),
        );
        // Unpaired leg must be skipped rather than zero-filled.
        aligned.insert(
            ("p1".into(), "2025-11-18T00:03:00Z".into()),
            (
                Some(Candle {
                    close: 100.0,
                    volume: 1.0,
                }),
                None,
            ),
        );

        let (obs, observed_pairs) = build_observations(&aligned, &pairs).unwrap();
        assert_eq!(observed_pairs.len(), 1);
        assert_eq!(obs.len(), 2);
        assert_eq!(obs[0].basis, 1.0);
        assert!((obs[0].basis_bps - 100.0).abs() < 1e-10);
        assert_eq!(obs[1].basis, -1.0);
        assert!((obs[1].basis_bps + 100.0).abs() < 1e-10);
    }

    #[test]
    fn rejects_zero_prices_and_does_not_fill_missing_legs() {
        let pairs = vec![Pair {
            id: "p1".into(),
            asset: "HYPE".into(),
            spot: "@107".into(),
            perp: "HYPE".into(),
            venue: "hyperliquid".into(),
            quote: "USDC".into(),
            status: "accepted".into(),
        }];
        let mut aligned = AlignedCandles::new();
        aligned.insert(
            ("p1".into(), "2025-11-18T00:01:00Z".into()),
            (
                Some(Candle {
                    close: 0.0,
                    volume: 1.0,
                }),
                Some(Candle {
                    close: 1.0,
                    volume: 1.0,
                }),
            ),
        );
        aligned.insert(
            ("p1".into(), "2025-11-18T00:02:00Z".into()),
            (
                Some(Candle {
                    close: 100.0,
                    volume: 1.0,
                }),
                None,
            ),
        );
        let (rows, observed_pairs) = build_observations(&aligned, &pairs).unwrap();
        assert!(rows.is_empty());
        assert!(observed_pairs.is_empty());
    }

    #[test]
    fn detects_phase_expansion_reversal_and_recovery() {
        let rows = vec![
            observation("2025-11-18T00:00:00Z", 0.0),
            observation("2025-11-18T00:01:00Z", 100.0),
            observation("2025-11-18T00:02:00Z", 150.0),
            observation("2025-11-18T00:03:00Z", -100.0),
            observation("2025-11-18T00:04:00Z", 0.0),
        ];
        let analytics = build_analytics(&rows, AnalyticsConfig::default()).unwrap();
        assert_eq!(
            analytics[2].phase.transition.as_deref(),
            Some("premium_expansion")
        );
        assert_eq!(
            analytics[3].phase.transition.as_deref(),
            Some("positive_to_negative")
        );
        assert_eq!(
            analytics[4].phase.transition.as_deref(),
            Some("discount_to_near_parity")
        );
        assert_eq!(analytics[4].phase.time_to_normalization_minutes, Some(1.0));
        assert_eq!(analytics[2].phase.longest_continuous_premium_minutes, 2.0);
    }

    #[test]
    fn future_observations_do_not_change_prior_rolling_statistics() {
        let prefix = vec![
            observation("2025-11-18T00:00:00Z", 10.0),
            observation("2025-11-18T00:01:00Z", 20.0),
            observation("2025-11-18T00:02:00Z", 30.0),
            observation("2025-11-18T00:03:00Z", 40.0),
        ];
        let mut with_future = prefix.clone();
        with_future.push(observation("2025-11-18T00:04:00Z", 9_000.0));
        let config = AnalyticsConfig {
            minimum_coverage_fraction: 0.1,
            ..AnalyticsConfig::default()
        };
        let before = build_analytics(&prefix, config).unwrap();
        let after = build_analytics(&with_future, config).unwrap();
        let before_last = before
            .iter()
            .find(|row| row.minute == "2025-11-18T00:03:00Z")
            .unwrap();
        let after_same_row = after
            .iter()
            .find(|row| row.minute == before_last.minute)
            .unwrap();
        assert_eq!(before_last.rolling[0].observations, 3);
        assert_eq!(before_last.rolling[0].mean_basis_bps, Some(20.0));
        assert_eq!(
            after_same_row.rolling[0].mean_basis_bps,
            before_last.rolling[0].mean_basis_bps
        );
    }
}
