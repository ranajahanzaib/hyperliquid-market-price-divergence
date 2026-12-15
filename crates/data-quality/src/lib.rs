use anyhow::{Context, Result};
use serde::Serialize;
use std::{
    fs::{self, File},
    path::Path,
};
use volume_engine::ReconciliationSummary;

pub fn write_json_atomic<T: Serialize>(
    path: impl AsRef<Path>,
    value: &T,
    pretty: bool,
) -> Result<()> {
    let path = path.as_ref();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.part");
    let file = File::create(&tmp).with_context(|| format!("create {}", tmp.display()))?;
    if pretty {
        serde_json::to_writer_pretty(file, value)?;
    } else {
        serde_json::to_writer(file, value)?;
    }
    fs::rename(&tmp, path).with_context(|| format!("rename {}", path.display()))?;
    Ok(())
}

pub fn build_candle_quality_report(
    revision: &str,
    source_rows: usize,
    matched_observations: usize,
    matched_pairs: usize,
    excluded_outcomes: usize,
    invalid_prices: usize,
    invalid_volumes: usize,
    duplicate_legs: usize,
) -> serde_json::Value {
    serde_json::json!({
        "source_revision": revision,
        "source_rows": source_rows,
        "matched_observations": matched_observations,
        "matched_pairs": matched_pairs,
        "excluded_hip4_outcome_rows": excluded_outcomes,
        "invalid_prices": invalid_prices,
        "invalid_volumes": invalid_volumes,
        "duplicate_matched_legs": duplicate_legs,
        "missing_intervals": "not interpolated; sparse candle rows are retained as missing",
        "mapping_validity": "present-day metadata candidate mappings are not proof of historical validity"
    })
}

pub fn build_fill_quality_report(
    revision: &str,
    source_rows: usize,
    selected_crossed_rows: usize,
    exceptional_rows: usize,
    invalid_rows: usize,
    matched_fill_minutes: usize,
    recon: &ReconciliationSummary,
) -> serde_json::Value {
    serde_json::json!({
        "source_revision": revision,
        "source_rows": source_rows,
        "selected_crossed_rows": selected_crossed_rows,
        "exceptional_execution_rows_excluded": exceptional_rows,
        "invalid_rows": invalid_rows,
        "counting_convention": "crossed=true counts each ordinary execution once per dataset documentation",
        "matched_fill_minutes": matched_fill_minutes,
        "minimum_executions_for_vwap_per_leg": 3,
        "candle_reconciliation": {
            "comparable_legs": recon.reconciled_legs,
            "missing_or_zero_candle_legs": recon.unreconciled_legs,
            "mean_absolute_relative_volume_error": (recon.reconciled_legs > 0)
                .then_some(recon.absolute_volume_error / recon.reconciled_legs as f64)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_fill_quality_with_reconciliation() {
        let recon = ReconciliationSummary {
            reconciled_legs: 4,
            unreconciled_legs: 1,
            absolute_volume_error: 0.2,
        };
        let report = build_fill_quality_report("rev1", 100, 50, 2, 1, 10, &recon);
        assert_eq!(report["candle_reconciliation"]["comparable_legs"], 4);
        assert_eq!(
            report["candle_reconciliation"]["mean_absolute_relative_volume_error"],
            0.05
        );
    }
}
