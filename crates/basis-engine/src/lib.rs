use anyhow::{Context, Result};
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
    pub observations: Vec<Observation>,
    pub pairs: Vec<Pair>,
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
        if !spot.close.is_finite() || spot.close <= 0.0 || !perp.close.is_finite() || perp.close <= 0.0 {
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

#[cfg(test)]
mod tests {
    use super::*;
    use price_alignment::Candle;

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
}
