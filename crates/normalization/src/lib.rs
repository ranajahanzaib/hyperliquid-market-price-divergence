use anyhow::{Context, Result, bail};
use chrono::{NaiveDateTime, SecondsFormat, Utc};
use polars::prelude::{AnyValue, TimeUnit};

pub fn parse_positive(value: &str) -> Result<f64> {
    let n = value
        .parse::<f64>()
        .with_context(|| format!("invalid numeric value {value}"))?;
    if !n.is_finite() || n <= 0.0 {
        bail!("value must be positive and finite, got {value}");
    }
    Ok(n)
}

pub fn parse_nonnegative(value: &str) -> Result<f64> {
    let n = value
        .parse::<f64>()
        .with_context(|| format!("invalid numeric volume {value}"))?;
    if !n.is_finite() || n < 0.0 {
        bail!("invalid negative/non-finite volume {value}");
    }
    Ok(n)
}

/// Converts a candle opening timestamp into its completed interval-end UTC RFC3339 timestamp.
pub fn completed_minute(value: AnyValue<'_>) -> Result<String> {
    let parsed = match value {
        AnyValue::Datetime(raw, unit, _) | AnyValue::DatetimeOwned(raw, unit, _) => {
            let (seconds, nanos) = match unit {
                TimeUnit::Milliseconds => (
                    raw.div_euclid(1_000),
                    (raw.rem_euclid(1_000) * 1_000_000) as u32,
                ),
                TimeUnit::Microseconds => (
                    raw.div_euclid(1_000_000),
                    (raw.rem_euclid(1_000_000) * 1_000) as u32,
                ),
                TimeUnit::Nanoseconds => (
                    raw.div_euclid(1_000_000_000),
                    raw.rem_euclid(1_000_000_000) as u32,
                ),
            };
            chrono::DateTime::<Utc>::from_timestamp(seconds, nanos)
                .context("minute timestamp out of range")?
                .naive_utc()
        }
        other => {
            let s = other.str_value();
            let s = s.trim();
            NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f")
                .or_else(|_| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S"))
                .with_context(|| format!("unrecognized Parquet minute timestamp: {s}"))?
        }
    };
    Ok((parsed + chrono::Duration::minutes(1))
        .and_utc()
        .to_rfc3339_opts(SecondsFormat::Secs, true))
}

/// Maps an execution timestamp to the end of its containing UTC minute bucket.
pub fn fill_minute_bucket(value: AnyValue<'_>) -> Result<String> {
    let timestamp_ms = match value {
        AnyValue::Datetime(raw, TimeUnit::Milliseconds, _)
        | AnyValue::DatetimeOwned(raw, TimeUnit::Milliseconds, _) => raw,
        AnyValue::Datetime(raw, TimeUnit::Microseconds, _)
        | AnyValue::DatetimeOwned(raw, TimeUnit::Microseconds, _) => raw.div_euclid(1_000),
        AnyValue::Datetime(raw, TimeUnit::Nanoseconds, _)
        | AnyValue::DatetimeOwned(raw, TimeUnit::Nanoseconds, _) => raw.div_euclid(1_000_000),
        other => {
            let s = other.str_value();
            return completed_minute(AnyValue::StringOwned(s.into_owned().into()));
        }
    };
    let end_minute = timestamp_ms.div_euclid(60_000) * 60_000 + 60_000;
    let dt = chrono::DateTime::<Utc>::from_timestamp_millis(end_minute)
        .context("fill timestamp out of range")?;
    Ok(dt.to_rfc3339_opts(SecondsFormat::Secs, true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completed_at_minute_end() {
        assert_eq!(
            completed_minute(AnyValue::String("2025-11-18 00:00:00")).unwrap(),
            "2025-11-18T00:01:00Z"
        );
    }

    #[test]
    fn fill_bucket_rounds_to_interval_end() {
        // 2025-11-18T00:00:15.500Z in ms -> 2025-11-18T00:01:00Z
        let ts_ms = 1_763_424_015_500_i64;
        assert_eq!(
            fill_minute_bucket(AnyValue::Datetime(ts_ms, TimeUnit::Milliseconds, None)).unwrap(),
            "2025-11-18T00:01:00Z"
        );
    }

    #[test]
    fn rejects_zero_and_nonfinite_close() {
        assert!(parse_positive("0").is_err());
        assert!(parse_positive("-1.5").is_err());
        assert!(parse_positive("NaN").is_err());
        assert!(parse_nonnegative("0").is_ok());
        assert!(parse_nonnegative("-0.1").is_err());
    }
}
