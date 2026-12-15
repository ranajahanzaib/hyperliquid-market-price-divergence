use anyhow::{Context, Result};
use instrument_registry::Pair;
use price_alignment::AlignedCandles;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Serialize)]
pub struct FillOutput {
    pub schema_version: u32,
    pub algorithm_version: String,
    pub revision: String,
    pub method: String,
    pub minimum_vwap_executions_per_leg: u32,
    pub observations: Vec<FillObservation>,
}

#[derive(Debug, Serialize)]
pub struct FillObservation {
    pub minute: String,
    pub pair_id: String,
    pub asset: String,
    pub venue: String,
    pub spot_execution_count: u64,
    pub spot_base_quantity: f64,
    pub spot_quote_notional_usdc: f64,
    pub spot_vwap: Option<f64>,
    pub spot_largest_execution: f64,
    pub spot_mean_execution_size: Option<f64>,
    pub spot_p50_execution_size: Option<f64>,
    pub spot_p90_execution_size: Option<f64>,
    pub spot_p99_execution_size: Option<f64>,
    pub perp_execution_count: u64,
    pub perp_base_quantity: f64,
    pub perp_quote_notional_usdc: f64,
    pub perp_vwap: Option<f64>,
    pub perp_largest_execution: f64,
    pub perp_mean_execution_size: Option<f64>,
    pub perp_p50_execution_size: Option<f64>,
    pub perp_p90_execution_size: Option<f64>,
    pub perp_p99_execution_size: Option<f64>,
    pub volume_ratio_perp_to_spot: Option<f64>,
    pub volume_share_perp: Option<f64>,
    pub vwap_basis_bps: Option<f64>,
}

#[derive(Debug, Default)]
pub struct FillSide {
    pub count: u64,
    pub quantity: f64,
    pub notional: f64,
    pub largest: f64,
    pub sizes: Vec<f64>,
}

#[derive(Debug, Default)]
pub struct FillPairMinute {
    pub spot: FillSide,
    pub perp: FillSide,
}

#[derive(Debug, Default)]
pub struct ReconciliationSummary {
    pub reconciled_legs: usize,
    pub unreconciled_legs: usize,
    pub absolute_volume_error: f64,
}

pub fn is_exceptional_direction(direction: &str) -> bool {
    direction.contains("Liquidated")
        || direction.contains("Auto-Deleveraging")
        || direction.contains("Net Child Vaults")
}

pub fn record_fill(side: &mut FillSide, price: f64, size: f64) {
    side.count += 1;
    side.quantity += size;
    side.notional += price * size;
    side.largest = side.largest.max(size);
    side.sizes.push(size);
}

pub fn vwap(side: &FillSide) -> Option<f64> {
    (side.quantity > 0.0).then_some(side.notional / side.quantity)
}

pub fn average(side: &FillSide) -> Option<f64> {
    (side.count > 0).then_some(side.quantity / side.count as f64)
}

pub fn size_quantiles(sizes: &mut [f64]) -> (Option<f64>, Option<f64>, Option<f64>) {
    if sizes.is_empty() {
        return (None, None, None);
    }
    sizes.sort_by(f64::total_cmp);
    let q = |p: f64| sizes[((sizes.len() - 1) as f64 * p).round() as usize];
    (Some(q(0.50)), Some(q(0.90)), Some(q(0.99)))
}

pub fn finalize_fill_observations(
    aggregates: HashMap<(String, String), FillPairMinute>,
    pairs: &[Pair],
    candles: &AlignedCandles,
) -> Result<(Vec<FillObservation>, ReconciliationSummary)> {
    let mut observations = Vec::with_capacity(aggregates.len());
    let mut recon = ReconciliationSummary::default();

    for ((pair_id, minute), mut aggregate) in aggregates {
        let pair = pairs
            .iter()
            .find(|p| p.id == pair_id)
            .context("fill mapping lookup failed")?;
        let (spot_p50, spot_p90, spot_p99) = size_quantiles(&mut aggregate.spot.sizes);
        let (perp_p50, perp_p90, perp_p99) = size_quantiles(&mut aggregate.perp.sizes);
        let spot_vwap = vwap(&aggregate.spot);
        let perp_vwap = vwap(&aggregate.perp);
        let vwap_basis_bps = match (
            aggregate.spot.count >= 3,
            aggregate.perp.count >= 3,
            spot_vwap,
            perp_vwap,
        ) {
            (true, true, Some(spot), Some(perp)) if spot > 0.0 => {
                Some((perp / spot - 1.0) * 10_000.0)
            }
            _ => None,
        };
        let total_base = aggregate.spot.quantity + aggregate.perp.quantity;
        let volume_ratio = (aggregate.spot.quantity > 0.0)
            .then_some(aggregate.perp.quantity / aggregate.spot.quantity);
        let volume_share = (total_base > 0.0).then_some(aggregate.perp.quantity / total_base);

        if let Some((Some(candle_spot), Some(candle_perp))) =
            candles.get(&(pair_id.clone(), minute.clone()))
        {
            recon.reconciled_legs += 2;
            if candle_spot.volume > 0.0 {
                recon.absolute_volume_error +=
                    (aggregate.spot.quantity / candle_spot.volume - 1.0).abs();
            } else {
                recon.unreconciled_legs += 1;
            }
            if candle_perp.volume > 0.0 {
                recon.absolute_volume_error +=
                    (aggregate.perp.quantity / candle_perp.volume - 1.0).abs();
            } else {
                recon.unreconciled_legs += 1;
            }
        } else {
            recon.unreconciled_legs += 2;
        }

        observations.push(FillObservation {
            minute,
            pair_id,
            asset: pair.asset.clone(),
            venue: pair.venue.clone(),
            spot_execution_count: aggregate.spot.count,
            spot_base_quantity: aggregate.spot.quantity,
            spot_quote_notional_usdc: aggregate.spot.notional,
            spot_vwap,
            spot_largest_execution: aggregate.spot.largest,
            spot_mean_execution_size: average(&aggregate.spot),
            spot_p50_execution_size: spot_p50,
            spot_p90_execution_size: spot_p90,
            spot_p99_execution_size: spot_p99,
            perp_execution_count: aggregate.perp.count,
            perp_base_quantity: aggregate.perp.quantity,
            perp_quote_notional_usdc: aggregate.perp.notional,
            perp_vwap,
            perp_largest_execution: aggregate.perp.largest,
            perp_mean_execution_size: average(&aggregate.perp),
            perp_p50_execution_size: perp_p50,
            perp_p90_execution_size: perp_p90,
            perp_p99_execution_size: perp_p99,
            volume_ratio_perp_to_spot: volume_ratio,
            volume_share_perp: volume_share,
            vwap_basis_bps,
        });
    }

    observations.sort_by(|a, b| a.minute.cmp(&b.minute).then(a.pair_id.cmp(&b.pair_id)));
    Ok((observations, recon))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_crossed_execution_contributes_one_fill_to_volume() {
        let mut side = FillSide::default();
        // A source fill is already one matched execution; participant roles are not extra trades.
        record_fill(&mut side, 100.0, 2.5);
        assert_eq!(side.count, 1);
        assert_eq!(side.quantity, 2.5);
        assert_eq!(side.notional, 250.0);
    }

    #[test]
    fn vwap_basis_requires_three_executions_per_side() {
        let pairs = vec![Pair {
            id: "p1".into(),
            asset: "HYPE".into(),
            spot: "@107".into(),
            perp: "HYPE".into(),
            venue: "hyperliquid".into(),
            quote: "USDC".into(),
            status: "accepted".into(),
        }];
        let mut aggs = HashMap::new();
        let mut bucket = FillPairMinute::default();
        for _ in 0..2 {
            record_fill(&mut bucket.spot, 100.0, 1.0);
            record_fill(&mut bucket.perp, 101.0, 1.0);
        }
        aggs.insert(("p1".into(), "2025-11-18T00:01:00Z".into()), bucket);

        let (obs, _) = finalize_fill_observations(aggs, &pairs, &AlignedCandles::new()).unwrap();
        assert_eq!(obs[0].vwap_basis_bps, None);

        let mut aggs2 = HashMap::new();
        let mut bucket2 = FillPairMinute::default();
        for _ in 0..3 {
            record_fill(&mut bucket2.spot, 100.0, 1.0);
            record_fill(&mut bucket2.perp, 101.0, 1.0);
        }
        aggs2.insert(("p1".into(), "2025-11-18T00:01:00Z".into()), bucket2);
        let (obs2, _) = finalize_fill_observations(aggs2, &pairs, &AlignedCandles::new()).unwrap();
        assert!((obs2[0].vwap_basis_bps.unwrap() - 100.0).abs() < 1e-10);
    }

    #[test]
    fn detects_exceptional_execution_directions() {
        assert!(is_exceptional_direction("Liquidated Cross"));
        assert!(is_exceptional_direction("Auto-Deleveraging"));
        assert!(is_exceptional_direction("Net Child Vaults"));
        assert!(!is_exceptional_direction("Open Long"));
    }
}
