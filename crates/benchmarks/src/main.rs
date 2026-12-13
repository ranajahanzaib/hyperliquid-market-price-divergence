use anyhow::{Context, Result, bail};
use duckdb::Connection;
use polars::prelude::*;
use std::{
    env,
    fs::{self, File},
    time::{Duration, Instant},
};
use tempfile::tempdir;

const DEFAULT_ROWS: usize = 250_000;
const DEFAULT_ITERATIONS: usize = 7;

fn main() -> Result<()> {
    let rows = env_usize("BENCH_ROWS", DEFAULT_ROWS)?;
    let iterations = env_usize("BENCH_ITERATIONS", DEFAULT_ITERATIONS)?;
    if rows == 0 || iterations < 3 {
        bail!("BENCH_ROWS must be positive and BENCH_ITERATIONS must be at least 3");
    }

    let directory = tempdir().context("create benchmark workspace")?;
    let source_path = directory.path().join("candles.parquet");
    let output_path = directory.path().join("normalized.parquet");
    write_fixture(&source_path, rows)?;
    let source_bytes = fs::metadata(&source_path)?.len();

    let ingestion_samples =
        benchmark_polars_ingestion(&source_path, &output_path, rows, iterations)?;
    let query_samples = benchmark_duckdb_query(&source_path, iterations)?;

    println!("Basis Observatory reproducible benchmark");
    println!(
        "dataset=generated deterministic candle fixture rows={rows} parquet_bytes={source_bytes}"
    );
    println!(
        "iterations={iterations} (first two are warm-up; reported value is median of measured iterations)"
    );
    report("polars_ingest_filter_write", &ingestion_samples, rows);
    report("duckdb_grouped_analytical_query", &query_samples, rows);
    println!(
        "Scope: local synthetic fixture; excludes source download and fixture generation. Results describe this machine and dependency build only."
    );
    Ok(())
}

fn env_usize(name: &str, default: usize) -> Result<usize> {
    env::var(name)
        .map(|raw| {
            anyhow::Context::with_context(raw.parse(), || format!("{name} must be an integer"))
        })
        .unwrap_or(Ok(default))
}

fn write_fixture(path: &std::path::Path, rows: usize) -> Result<()> {
    let pair_ids: Vec<i64> = (0..rows).map(|row| (row % 16) as i64).collect();
    let timestamps: Vec<i64> = (0..rows)
        .map(|row| 1_763_424_000 + (row / 16) as i64 * 60)
        .collect();
    let spot: Vec<f64> = (0..rows)
        .map(|row| 10.0 + (row % 1_000) as f64 / 100.0)
        .collect();
    let perp: Vec<f64> = (0..rows)
        .map(|row| 10.0 + (row % 1_000) as f64 / 100.0 + ((row % 41) as f64 - 20.0) / 10_000.0)
        .collect();
    let volume: Vec<f64> = (0..rows).map(|row| (row % 100 + 1) as f64 / 10.0).collect();
    let mut frame = DataFrame::new(
        rows,
        vec![
            Series::new("pair_id".into(), pair_ids).into(),
            Series::new("timestamp".into(), timestamps).into(),
            Series::new("spot".into(), spot).into(),
            Series::new("perp".into(), perp).into(),
            Series::new("volume".into(), volume).into(),
        ],
    )?;
    ParquetWriter::new(File::create(path)?).finish(&mut frame)?;
    Ok(())
}

fn benchmark_polars_ingestion(
    source_path: &std::path::Path,
    output_path: &std::path::Path,
    rows: usize,
    iterations: usize,
) -> Result<Vec<Duration>> {
    let source = source_path.to_string_lossy().into_owned();
    let mut samples = Vec::with_capacity(iterations - 2);
    for iteration in 0..iterations {
        let started = Instant::now();
        let mut output =
            LazyFrame::scan_parquet(source.as_str().into(), ScanArgsParquet::default())?
                .filter(col("pair_id").lt(lit(8_i64)))
                .select([
                    col("pair_id"),
                    col("timestamp"),
                    col("spot"),
                    col("perp"),
                    col("volume"),
                    ((col("perp") / col("spot") - lit(1.0)) * lit(10_000.0)).alias("basis_bps"),
                ])
                .collect()?;
        ParquetWriter::new(File::create(output_path)?).finish(&mut output)?;
        let output_rows = output.height();
        let elapsed = started.elapsed();
        let expected_rows = (rows / 16) * 8 + (rows % 16).min(8);
        if output_rows != expected_rows {
            bail!("Polars fixture query returned {output_rows} rows, expected {expected_rows}");
        }
        if iteration >= 2 {
            samples.push(elapsed);
        }
    }
    Ok(samples)
}

fn benchmark_duckdb_query(
    source_path: &std::path::Path,
    iterations: usize,
) -> Result<Vec<Duration>> {
    let connection = Connection::open_in_memory()?;
    let query = "SELECT sum(group_rows) FROM (SELECT pair_id, date_trunc('minute', to_timestamp(timestamp)) AS minute, count(*) AS group_rows, avg((perp / spot - 1) * 10000) AS mean_basis_bps, sum(volume) AS base_volume FROM read_parquet(?) WHERE pair_id < 8 GROUP BY pair_id, minute)";
    let mut statement = connection.prepare(query)?;
    let path = source_path
        .to_str()
        .context("benchmark path is not UTF-8")?;
    let mut samples = Vec::with_capacity(iterations - 2);
    for iteration in 0..iterations {
        let started = Instant::now();
        let matched_rows: i64 = statement.query_row([path], |row| row.get(0))?;
        let elapsed = started.elapsed();
        if matched_rows <= 0 {
            bail!("DuckDB analytical query returned no matching rows");
        }
        if iteration >= 2 {
            samples.push(elapsed);
        }
    }
    Ok(samples)
}

fn report(name: &str, samples: &[Duration], input_rows: usize) {
    let mut sorted = samples.to_vec();
    sorted.sort_unstable();
    let median = sorted[sorted.len() / 2];
    let seconds = median.as_secs_f64();
    println!(
        "benchmark={name} median_ms={:.3} input_rows_per_second={:.0}",
        seconds * 1000.0,
        input_rows as f64 / seconds
    );
}
