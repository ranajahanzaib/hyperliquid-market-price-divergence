use basis_engine::Observation;
use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct DivergenceEvent {
    pub id: String,
    pub pair_id: String,
    pub asset: String,
    pub spot_instrument: String,
    pub perpetual_instrument: String,
    pub venue: String,
    pub start: String,
    pub peak_at: String,
    pub end: String,
    pub peak_basis_bps: f64,
    pub mean_basis_bps: f64,
    pub duration_minutes: f64,
    pub classification: String,
    pub spot_volume: f64,
    pub perpetual_volume: f64,
    pub detection_method: String,
    pub threshold_bps: f64,
    pub right_censored: bool,
}

pub fn detect_events(
    observations: &[Observation],
    threshold_bps: f64,
    min_duration_minutes: i64,
) -> Vec<DivergenceEvent> {
    let mut by_pair: HashMap<&str, Vec<&Observation>> = HashMap::new();
    for obs in observations {
        if obs.basis_bps.is_finite() {
            by_pair.entry(obs.pair_id.as_str()).or_default().push(obs);
        }
    }

    let mut events = Vec::new();
    for (pair_id, mut rows) in by_pair {
        rows.sort_by(|a, b| a.minute.cmp(&b.minute));
        if rows.is_empty() {
            continue;
        }
        let pair_end = rows.last().unwrap().minute.as_str();
        let mut episode: Vec<&Observation> = Vec::new();

        let flush = |episode: &mut Vec<&Observation>, events: &mut Vec<DivergenceEvent>| {
            if episode.is_empty() {
                return;
            }
            if let (Ok(start), Ok(end)) = (
                DateTime::parse_from_rfc3339(&episode[0].minute),
                DateTime::parse_from_rfc3339(&episode.last().unwrap().minute),
            ) {
                let duration = end.signed_duration_since(start) + Duration::minutes(1);
                if duration.num_minutes() >= min_duration_minutes {
                    let mut sum = 0.0;
                    let mut spot_vol = 0.0;
                    let mut perp_vol = 0.0;
                    let mut peak = episode[0];
                    for &row in episode.iter() {
                        sum += row.basis_bps;
                        spot_vol += row.spot_volume;
                        perp_vol += row.perp_volume;
                        if row.basis_bps.abs() > peak.basis_bps.abs() {
                            peak = row;
                        }
                    }
                    let classification = if peak.basis_bps < 0.0 {
                        "discount"
                    } else {
                        "premium"
                    };
                    events.push(DivergenceEvent {
                        id: format!("{pair_id}-{}", episode[0].minute),
                        pair_id: pair_id.to_string(),
                        asset: episode[0].asset.clone(),
                        spot_instrument: episode[0].spot_coin.clone(),
                        perpetual_instrument: episode[0].perp_coin.clone(),
                        venue: episode[0].venue.clone(),
                        start: episode[0].minute.clone(),
                        peak_at: peak.minute.clone(),
                        end: episode.last().unwrap().minute.clone(),
                        peak_basis_bps: peak.basis_bps,
                        mean_basis_bps: sum / episode.len() as f64,
                        duration_minutes: duration.num_minutes() as f64,
                        classification: classification.to_string(),
                        spot_volume: spot_vol,
                        perpetual_volume: perp_vol,
                        detection_method: "absolute_basis_threshold".to_string(),
                        threshold_bps,
                        right_censored: episode.last().unwrap().minute == pair_end,
                    });
                }
            }
            episode.clear();
        };

        for row in rows {
            if row.basis_bps.abs() < threshold_bps {
                flush(&mut episode, &mut events);
                continue;
            }
            if let Some(prev) = episode.last() {
                if let (Ok(prev_dt), Ok(curr_dt)) = (
                    DateTime::parse_from_rfc3339(&prev.minute),
                    DateTime::parse_from_rfc3339(&row.minute),
                ) {
                    let prev_utc: DateTime<Utc> = prev_dt.with_timezone(&Utc);
                    let curr_utc: DateTime<Utc> = curr_dt.with_timezone(&Utc);
                    if curr_utc.signed_duration_since(prev_utc) > Duration::minutes(2) {
                        flush(&mut episode, &mut events);
                    }
                }
            }
            episode.push(row);
        }
        flush(&mut episode, &mut events);
    }

    events.sort_by(|a, b| b.start.cmp(&a.start).then(a.pair_id.cmp(&b.pair_id)));
    events
}

#[cfg(test)]
mod tests {
    use super::*;

    fn obs(minute: &str, basis_bps: f64) -> Observation {
        Observation {
            minute: minute.into(),
            pair_id: "p1".into(),
            asset: "HYPE".into(),
            venue: "hyperliquid".into(),
            spot_coin: "@107".into(),
            perp_coin: "HYPE".into(),
            spot: 100.0,
            perp: 100.0 * (1.0 + basis_bps / 10_000.0),
            basis: 0.0,
            basis_bps,
            spot_volume: 1.0,
            perp_volume: 2.0,
        }
    }

    #[test]
    fn merges_one_minute_gap_and_marks_right_censored() {
        let rows = vec![
            obs("2025-11-18T00:00:00Z", -60.0),
            obs("2025-11-18T00:02:00Z", -80.0),
        ];
        let events = detect_events(&rows, 50.0, 3);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].duration_minutes, 3.0);
        assert_eq!(events[0].classification, "discount");
        assert!(events[0].right_censored);
    }
}
