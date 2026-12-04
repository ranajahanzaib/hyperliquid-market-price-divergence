use anyhow::{Context, Result, bail};
use chrono::{NaiveDate, NaiveDateTime, SecondsFormat, Utc};
use clap::{Parser, Subcommand};
use polars::prelude::*;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::Read,
    path::PathBuf,
    time::Duration,
};

const REPOSITORY: &str = "Hydromancer/hyperliquid-reservoir";
const REVISION: &str = "6b40203b4363771c26d4b1ecfda7dca92263e3d4";
const START: &str = "2025-11-18";
const DAYS: usize = 7;

#[derive(Parser)]
#[command(
    name = "basis",
    about = "Incremental Hyperliquid market data ingestion and validation"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}
#[derive(Subcommand)]
enum Command {
    Estimate,
    IngestStarter {
        #[arg(long)]
        candles_only: bool,
    },
}
#[derive(Deserialize)]
struct SourceEntry {
    path: String,
    size: Option<u64>,
    lfs: Option<SourceLfs>,
}
#[derive(Deserialize)]
struct SourceLfs {
    oid: String,
}
#[derive(Deserialize, Serialize, Clone)]
struct Pair {
    id: String,
    asset: String,
    spot: String,
    perp: String,
    venue: String,
    quote: String,
    status: String,
}
#[derive(Deserialize)]
struct Registry {
    pairs: Vec<Pair>,
}
#[derive(Serialize)]
struct Observation {
    minute: String,
    pair_id: String,
    asset: String,
    venue: String,
    spot_coin: String,
    perp_coin: String,
    spot: f64,
    perp: f64,
    basis: f64,
    basis_bps: f64,
    spot_volume: f64,
    perp_volume: f64,
}
#[derive(Serialize)]
struct Output {
    schema_version: u32,
    algorithm_version: String,
    revision: String,
    source: String,
    retrieved_at: String,
    start_date: String,
    end_date: String,
    alignment: String,
    observations: Vec<Observation>,
    pairs: Vec<Pair>,
}
#[derive(Serialize)]
struct FillOutput {
    schema_version: u32,
    algorithm_version: String,
    revision: String,
    method: String,
    minimum_vwap_executions_per_leg: u32,
    observations: Vec<FillObservation>,
}
#[derive(Serialize)]
struct FillObservation {
    minute: String,
    pair_id: String,
    asset: String,
    venue: String,
    spot_execution_count: u64,
    spot_base_quantity: f64,
    spot_quote_notional_usdc: f64,
    spot_vwap: Option<f64>,
    spot_largest_execution: f64,
    spot_mean_execution_size: Option<f64>,
    spot_p50_execution_size: Option<f64>,
    spot_p90_execution_size: Option<f64>,
    spot_p99_execution_size: Option<f64>,
    perp_execution_count: u64,
    perp_base_quantity: f64,
    perp_quote_notional_usdc: f64,
    perp_vwap: Option<f64>,
    perp_largest_execution: f64,
    perp_mean_execution_size: Option<f64>,
    perp_p50_execution_size: Option<f64>,
    perp_p90_execution_size: Option<f64>,
    perp_p99_execution_size: Option<f64>,
    volume_ratio_perp_to_spot: Option<f64>,
    volume_share_perp: Option<f64>,
    vwap_basis_bps: Option<f64>,
}
#[derive(Default)]
struct FillSide {
    count: u64,
    quantity: f64,
    notional: f64,
    largest: f64,
    sizes: Vec<f64>,
}
#[derive(Default)]
struct FillPairMinute {
    spot: FillSide,
    perp: FillSide,
}
#[derive(Clone)]
struct Candle {
    close: f64,
    volume: f64,
}

fn main() -> Result<()> {
    match Cli::parse().command {
        Command::Estimate => estimate(),
        Command::IngestStarter { candles_only } => ingest_starter(candles_only),
    }
}
fn estimate() -> Result<()> {
    let dates = date_partitions()?;
    let client = http_client()?;
    let candles = discover_partitions(&client, "candles_1m", &dates)?;
    let spot_fills = discover_partitions(&client, "fills_spot", &dates)?;
    let perp_fills = discover_partitions(&client, "fills_perp/hyperliquid", &dates)?;
    let candle_bytes = total_size(&candles);
    let fill_bytes = total_size(&spot_fills) + total_size(&perp_fills);
    println!(
        "Starter window: {} through {} UTC ({} complete days)",
        dates.first().unwrap(),
        dates.last().unwrap(),
        dates.len()
    );
    println!(
        "Discovered {} daily candle partitions: {} MB compressed.",
        candles.len(),
        candle_bytes / 1_000_000
    );
    println!(
        "Discovered {} spot and native-perpetual fill partitions: {} MB compressed.",
        spot_fills.len() + perp_fills.len(),
        fill_bytes / 1_000_000
    );
    println!(
        "Fill files are whole-day partitions and cannot be filtered by market before retrieval."
    );
    println!("Source revision: {REVISION}");
    Ok(())
}
fn http_client() -> Result<Client> {
    Ok(Client::builder()
        .timeout(Duration::from_secs(1800))
        .user_agent("basis-observatory/0.1")
        .build()?)
}
fn discover_partitions(
    client: &Client,
    directory: &str,
    dates: &[String],
) -> Result<Vec<SourceEntry>> {
    let url = format!(
        "https://huggingface.co/api/datasets/{REPOSITORY}/tree/{REVISION}/{directory}?recursive=false&expand=false"
    );
    let entries: Vec<SourceEntry> = client.get(url).send()?.error_for_status()?.json()?;
    let mut selected: Vec<SourceEntry> = entries
        .into_iter()
        .filter(|entry| {
            dates.iter().any(|date| entry.path.contains(date)) && entry.path.ends_with(".parquet")
        })
        .collect();
    selected.sort_by(|a, b| a.path.cmp(&b.path));
    if selected.len() != dates.len() {
        bail!(
            "Expected {} source partitions under {directory}, discovered {} at revision {REVISION}",
            dates.len(),
            selected.len()
        );
    }
    Ok(selected)
}
fn total_size(entries: &[SourceEntry]) -> u64 {
    entries.iter().map(|e| e.size.unwrap_or(0)).sum()
}
fn download_partition(
    client: &Client,
    url: &str,
    dest: &PathBuf,
    expected_size: Option<u64>,
    expected_sha: Option<&str>,
) -> Result<&'static str> {
    let source_path = dest
        .strip_prefix("data/raw")
        .context("partition path must remain under data/raw")?;
    if source_path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        bail!("unsafe partition path");
    }
    fs::create_dir_all(
        dest.parent()
            .context("partition parent directory missing")?,
    )?;
    let status = if dest.exists() {
        "reused"
    } else {
        let label = source_path.display();
        println!(
            "Downloading {label} ({} MB)",
            expected_size.unwrap_or_default() / 1_000_000
        );
        let mut response = client
            .get(url)
            .send()?
            .error_for_status()
            .with_context(|| format!("download {label}"))?;
        let tmp = dest.with_extension("parquet.part");
        let mut out = File::create(&tmp)?;
        std::io::copy(&mut response, &mut out)?;
        out.sync_all()?;
        fs::rename(&tmp, dest)?;
        "downloaded"
    };
    let actual_size = fs::metadata(dest)?.len();
    if let Some(expected) = expected_size {
        if actual_size != expected {
            bail!(
                "partition size mismatch for {}: expected {expected}, got {actual_size}",
                source_path.display()
            );
        }
    }
    if let Some(expected) = expected_sha {
        let actual = sha256(dest)?;
        if actual != expected {
            bail!(
                "partition SHA-256 mismatch for {}: expected {expected}, got {actual}",
                source_path.display()
            );
        }
    }
    Ok(status)
}
fn ingest_starter(candles_only: bool) -> Result<()> {
    estimate()?;
    let dates = date_partitions()?;
    let registry: Registry = serde_json::from_reader(
        File::open("config/pairs.json").context("open config/pairs.json")?,
    )?;
    let pairs: Vec<Pair> = registry
        .pairs
        .into_iter()
        .filter(|p| p.status == "accepted" && p.venue == "hyperliquid" && p.quote == "USDC")
        .collect();
    if pairs.is_empty() {
        bail!("No eligible mappings in config/pairs.json")
    }
    fs::create_dir_all("data/raw/candles_1m")?;
    fs::create_dir_all("data/metadata")?;
    let client = http_client()?;
    let candle_partitions = discover_partitions(&client, "candles_1m", &dates)?;
    let mut provenance = Vec::new();
    let mut paired: HashMap<(String, String), (Option<Candle>, Option<Candle>)> = HashMap::new();
    let mut total_source_rows = 0usize;
    let mut invalid_prices = 0usize;
    let mut invalid_volumes = 0usize;
    let mut duplicate_legs = 0usize;
    let mut excluded_outcomes = 0usize;
    for entry in candle_partitions {
        let source_path = entry.path;
        let date = dates
            .iter()
            .find(|d| source_path.contains(d.as_str()))
            .context("partition date not found")?
            .clone();
        let url = format!(
            "https://huggingface.co/datasets/{REPOSITORY}/resolve/{REVISION}/{source_path}"
        );
        let dest = PathBuf::from("data/raw").join(&source_path);
        let expected_sha = entry.lfs.as_ref().map(|v| v.oid.as_str());
        let download_status = download_partition(&client, &url, &dest, entry.size, expected_sha)?;
        let checksum = sha256(&dest)?;
        let bytes = fs::metadata(&dest)?.len();
        let frame = ParquetReader::new(File::open(&dest)?)
            .set_low_memory(true)
            .finish()
            .map_err(|e| anyhow::anyhow!("read {source_path}: {e}"))?;
        for required in ["minute", "coin", "dex", "asset_class", "close", "volume"] {
            if frame.column(required).is_err() {
                bail!("Source schema missing required candle field: {required}")
            }
        }
        let minutes = frame.column("minute")?;
        let coins = frame.column("coin")?;
        let dexes = frame.column("dex")?;
        let classes = frame.column("asset_class")?;
        let closes = frame.column("close")?;
        let volumes = frame.column("volume")?;
        let row_count = frame.height();
        total_source_rows += row_count;
        let (mut invalid_prices_file, mut invalid_volumes_file, mut duplicate_legs_file) =
            (0usize, 0usize, 0usize);
        let mut by_spot: HashMap<&str, Vec<usize>> = HashMap::new();
        let mut by_perp: HashMap<&str, Vec<usize>> = HashMap::new();
        for (ix, p) in pairs.iter().enumerate() {
            by_spot.entry(p.spot.as_str()).or_default().push(ix);
            by_perp.entry(p.perp.as_str()).or_default().push(ix);
        }
        for i in 0..frame.height() {
            let coin = coins.get(i)?.str_value();
            let class = classes.get(i)?.str_value();
            let venue = dexes.get(i)?.str_value();
            if venue != "hyperliquid" {
                continue;
            }
            let is_spot = class == "spot";
            if class == "outcome" {
                excluded_outcomes += 1;
            }
            if !is_spot && class != "perp" {
                continue;
            }
            let candidates = if is_spot {
                by_spot.get(coin.as_ref())
            } else {
                by_perp.get(coin.as_ref())
            };
            let Some(ids) = candidates else { continue };
            let close = match parse_positive(&closes.get(i)?.str_value()) {
                Ok(v) => v,
                Err(_) => {
                    invalid_prices += 1;
                    invalid_prices_file += 1;
                    continue;
                }
            };
            let volume = match parse_nonnegative(&volumes.get(i)?.str_value()) {
                Ok(v) => v,
                Err(_) => {
                    invalid_volumes += 1;
                    invalid_volumes_file += 1;
                    continue;
                }
            };
            let minute = completed_minute(minutes.get(i)?)?;
            for ix in ids {
                let p = &pairs[*ix];
                let entry = paired
                    .entry((p.id.clone(), minute.clone()))
                    .or_insert((None, None));
                let c = Candle { close, volume };
                let slot = if is_spot { &mut entry.0 } else { &mut entry.1 };
                if slot.is_some() {
                    duplicate_legs += 1;
                    duplicate_legs_file += 1;
                } else {
                    *slot = Some(c);
                }
            }
        }
        provenance.push(serde_json::json!({"dataset":"candles_1m","source_file":url,"partition_date":date,"venue":"all","retrieved_at":Utc::now().to_rfc3339(),"sha256":checksum,"source_sha256":expected_sha,"bytes":bytes,"row_count":row_count,"source_revision":REVISION,"schema_version":"reservoir-candles_1m-v1","download_status":download_status,"processing_status":"processed","validation_errors":{"nonpositive_or_nonfinite_prices":invalid_prices_file,"invalid_volumes":invalid_volumes_file,"duplicate_matched_legs":duplicate_legs_file}}));
    }
    let mut observations = Vec::new();
    let mut seen = HashMap::<String, usize>::new();
    for ((pair_id, minute), (spot, perp)) in &paired {
        let (Some(spot), Some(perp)) = (spot.as_ref(), perp.as_ref()) else {
            continue;
        };
        let p = pairs
            .iter()
            .find(|p| p.id == *pair_id)
            .context("mapping lookup failed")?;
        let b = perp.close - spot.close;
        let bps = (perp.close / spot.close - 1.0) * 10_000.0;
        if !b.is_finite() || !bps.is_finite() {
            continue;
        };
        *seen.entry(pair_id.clone()).or_default() += 1;
        observations.push(Observation {
            minute: minute.clone(),
            pair_id: pair_id.clone(),
            asset: p.asset.clone(),
            venue: p.venue.clone(),
            spot_coin: p.spot.clone(),
            perp_coin: p.perp.clone(),
            spot: spot.close,
            perp: perp.close,
            basis: b,
            basis_bps: bps,
            spot_volume: spot.volume,
            perp_volume: perp.volume,
        });
    }
    observations.sort_by(|a, b| a.minute.cmp(&b.minute).then(a.pair_id.cmp(&b.pair_id)));
    let actual_pairs: Vec<Pair> = pairs
        .into_iter()
        .filter(|p| seen.contains_key(&p.id))
        .collect();
    let (fill_output, fill_manifest, fill_quality) = if candles_only {
        (
            None,
            Vec::new(),
            serde_json::json!({"status":"not_ingested","reason":"--candles-only was selected"}),
        )
    } else {
        let (result, manifests, quality) =
            ingest_fill_partitions(&client, &dates, &actual_pairs, &paired)?;
        let tmp = "data/processed/fills.json.part";
        serde_json::to_writer(File::create(tmp)?, &result)?;
        fs::rename(tmp, "data/processed/fills.json")?;
        (Some(result), manifests, quality)
    };
    let dates = date_partitions()?;
    let output=Output{schema_version:1,algorithm_version:"basis-candles-v1".into(),revision:REVISION.into(),source:format!("https://huggingface.co/datasets/{REPOSITORY}"),retrieved_at:Utc::now().to_rfc3339(),start_date:dates.first().unwrap().clone(),end_date:dates.last().unwrap().clone(),alignment:"same completed 1-minute UTC candle interval; each close is available at minute end; missing intervals are not filled".into(),observations,pairs:actual_pairs};
    fs::create_dir_all("data/processed")?;
    let tmp = "data/processed/basis.json.part";
    serde_json::to_writer(File::create(tmp)?, &output)?;
    fs::rename(tmp, "data/processed/basis.json")?;
    serde_json::to_writer_pretty(
        File::create("data/metadata/ingestion_manifest.json")?,
        &provenance
            .into_iter()
            .chain(fill_manifest)
            .collect::<Vec<_>>(),
    )?;
    serde_json::to_writer_pretty(
        File::create("data/metadata/quality-report.json")?,
        &serde_json::json!({"source_revision":REVISION,"source_rows":total_source_rows,"matched_observations":output.observations.len(),"matched_pairs":output.pairs.len(),"excluded_hip4_outcome_rows":excluded_outcomes,"invalid_prices":invalid_prices,"invalid_volumes":invalid_volumes,"duplicate_matched_legs":duplicate_legs,"missing_intervals":"not interpolated; sparse candle rows are retained as missing","mapping_validity":"present-day metadata candidate mappings are not proof of historical validity"}),
    )?;
    serde_json::to_writer_pretty(
        File::create("data/metadata/fill-quality-report.json")?,
        &fill_quality,
    )?;
    println!(
        "Published {} matched observations across {} observed pairs. Output: data/processed/basis.json",
        output.observations.len(),
        output.pairs.len()
    );
    if output.observations.is_empty() {
        println!(
            "No matched observations were present in this date range; registry candidates do not prove historical market listings."
        )
    }
    if let Some(result) = fill_output {
        println!(
            "Published {} crossed-fill minute aggregates. Output: data/processed/fills.json",
            result.observations.len()
        );
    }
    Ok(())
}
fn ingest_fill_partitions(
    client: &Client,
    dates: &[String],
    pairs: &[Pair],
    candles: &HashMap<(String, String), (Option<Candle>, Option<Candle>)>,
) -> Result<(FillOutput, Vec<serde_json::Value>, serde_json::Value)> {
    let spot_partitions = discover_partitions(client, "fills_spot", dates)?;
    let perp_partitions = discover_partitions(client, "fills_perp/hyperliquid", dates)?;
    let mut files = Vec::new();
    files.extend(spot_partitions.into_iter().map(|e| (e, true)));
    files.extend(perp_partitions.into_iter().map(|e| (e, false)));
    let mut aggregates = HashMap::<(String, String), FillPairMinute>::new();
    let mut manifest = Vec::new();
    let mut source_rows = 0usize;
    let mut selected_crossed_rows = 0usize;
    let mut invalid_rows = 0usize;
    let mut exceptional_rows = 0usize;
    let mut reconciled_legs = 0usize;
    let mut unreconciled_legs = 0usize;
    let mut absolute_volume_error = 0.0f64;
    let by_spot: HashMap<&str, Vec<usize>> = {
        let mut map = HashMap::new();
        for (ix, p) in pairs.iter().enumerate() {
            map.entry(p.spot.as_str()).or_insert_with(Vec::new).push(ix);
        }
        map
    };
    let by_perp: HashMap<&str, Vec<usize>> = {
        let mut map = HashMap::new();
        for (ix, p) in pairs.iter().enumerate() {
            map.entry(p.perp.as_str()).or_insert_with(Vec::new).push(ix);
        }
        map
    };
    for (entry, is_spot) in files {
        let source_path = entry.path;
        let date = dates
            .iter()
            .find(|d| source_path.contains(d.as_str()))
            .context("fill partition date not found")?
            .clone();
        let url = format!(
            "https://huggingface.co/datasets/{REPOSITORY}/resolve/{REVISION}/{source_path}"
        );
        let dest = PathBuf::from("data/raw").join(&source_path);
        let expected_sha = entry.lfs.as_ref().map(|v| v.oid.as_str());
        let download_status = download_partition(client, &url, &dest, entry.size, expected_sha)?;
        let checksum = sha256(&dest)?;
        let bytes = fs::metadata(&dest)?.len();
        let mut metadata_reader = ParquetReader::new(File::open(&dest)?);
        let file_rows = metadata_reader.num_rows()?;
        source_rows += file_rows;
        let mut market_filter = lit(false);
        for pair in pairs {
            let coin = if is_spot {
                pair.spot.clone()
            } else {
                pair.perp.clone()
            };
            market_filter = market_filter.or(col("coin").eq(lit(coin)));
        }
        let query = LazyFrame::scan_parquet(
            dest.to_str().context("non-UTF8 source path")?.into(),
            ScanArgsParquet::default(),
        )?
        .filter(col("crossed").eq(lit(true)).and(market_filter))
        .select([
            col("timestamp"),
            col("coin"),
            col("direction"),
            col("price"),
            col("size"),
        ]);
        let frame = query
            .collect()
            .map_err(|e| anyhow::anyhow!("filter fill partition {source_path}: {e}"))?;
        for required in ["timestamp", "coin", "direction", "price", "size"] {
            if frame.column(required).is_err() {
                bail!("Fill schema missing required field `{required}` in {source_path}");
            }
        }
        let timestamps = frame.column("timestamp")?;
        let coins = frame.column("coin")?;
        let directions = frame.column("direction")?;
        let prices = frame.column("price")?;
        let sizes = frame.column("size")?;
        selected_crossed_rows += frame.height();
        let mut invalid_file = 0usize;
        let mut exceptional_file = 0usize;
        for i in 0..frame.height() {
            let coin = coins.get(i)?.str_value();
            let direction = directions.get(i)?.str_value();
            if direction.contains("Liquidated")
                || direction.contains("Auto-Deleveraging")
                || direction.contains("Net Child Vaults")
            {
                exceptional_rows += 1;
                exceptional_file += 1;
                continue;
            }
            let candidates = if is_spot {
                by_spot.get(coin.as_ref())
            } else {
                by_perp.get(coin.as_ref())
            };
            let Some(pair_indices) = candidates else {
                continue;
            };
            let price = match parse_positive(&prices.get(i)?.str_value()) {
                Ok(v) => v,
                Err(_) => {
                    invalid_rows += 1;
                    invalid_file += 1;
                    continue;
                }
            };
            let size = match parse_positive(&sizes.get(i)?.str_value()) {
                Ok(v) => v,
                Err(_) => {
                    invalid_rows += 1;
                    invalid_file += 1;
                    continue;
                }
            };
            let minute = fill_minute_bucket(timestamps.get(i)?)?;
            let notional = price * size;
            if !notional.is_finite() {
                invalid_rows += 1;
                invalid_file += 1;
                continue;
            }
            for pair_index in pair_indices {
                let pair = &pairs[*pair_index];
                let bucket = aggregates
                    .entry((pair.id.clone(), minute.clone()))
                    .or_default();
                let side = if is_spot {
                    &mut bucket.spot
                } else {
                    &mut bucket.perp
                };
                side.count += 1;
                side.quantity += size;
                side.notional += notional;
                side.largest = side.largest.max(size);
                side.sizes.push(size);
            }
        }
        manifest.push(serde_json::json!({"dataset":if is_spot{"fills_spot"}else{"fills_perp"},"source_file":url,"partition_date":date,"venue":if is_spot{"spot"}else{"hyperliquid"},"retrieved_at":Utc::now().to_rfc3339(),"sha256":checksum,"source_sha256":expected_sha,"bytes":bytes,"source_row_count":file_rows,"selected_crossed_rows":frame.height(),"exceptional_execution_rows_excluded":exceptional_file,"source_revision":REVISION,"schema_version":"reservoir-fills-v1","download_status":download_status,"processing_status":"processed","counting_convention":"crossed=true","validation_errors":{"invalid_price_or_size":invalid_file}}));
    }
    let mut observations = Vec::with_capacity(aggregates.len());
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
            reconciled_legs += 2;
            if candle_spot.volume > 0.0 {
                absolute_volume_error += (aggregate.spot.quantity / candle_spot.volume - 1.0).abs();
            } else {
                unreconciled_legs += 1;
            }
            if candle_perp.volume > 0.0 {
                absolute_volume_error += (aggregate.perp.quantity / candle_perp.volume - 1.0).abs();
            } else {
                unreconciled_legs += 1;
            }
        } else {
            unreconciled_legs += 2;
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
    let quality = serde_json::json!({"source_revision":REVISION,"source_rows":source_rows,"selected_crossed_rows":selected_crossed_rows,"exceptional_execution_rows_excluded":exceptional_rows,"invalid_rows":invalid_rows,"counting_convention":"crossed=true counts each ordinary execution once per dataset documentation","matched_fill_minutes":observations.len(),"minimum_executions_for_vwap_per_leg":3,"candle_reconciliation":{"comparable_legs":reconciled_legs,"missing_or_zero_candle_legs":unreconciled_legs,"mean_absolute_relative_volume_error":(reconciled_legs>0).then_some(absolute_volume_error/reconciled_legs as f64)}});
    let output = FillOutput { schema_version:1, algorithm_version:"crossed-fill-aggregates-v1".into(), revision:REVISION.into(), method:"crossed=true fills; size is base quantity; price*size is quote notional in USDC; VWAP comparison uses same completed UTC minute and requires at least three fills on each side".into(), minimum_vwap_executions_per_leg:3, observations };
    Ok((output, manifest, quality))
}
fn vwap(side: &FillSide) -> Option<f64> {
    (side.quantity > 0.0).then_some(side.notional / side.quantity)
}
fn average(side: &FillSide) -> Option<f64> {
    (side.count > 0).then_some(side.quantity / side.count as f64)
}
fn size_quantiles(sizes: &mut [f64]) -> (Option<f64>, Option<f64>, Option<f64>) {
    if sizes.is_empty() {
        return (None, None, None);
    }
    sizes.sort_by(f64::total_cmp);
    let q = |p: f64| sizes[((sizes.len() - 1) as f64 * p).round() as usize];
    (Some(q(0.50)), Some(q(0.90)), Some(q(0.99)))
}
fn fill_minute_bucket(value: AnyValue<'_>) -> Result<String> {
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
fn date_partitions() -> Result<Vec<String>> {
    let start = NaiveDate::parse_from_str(START, "%Y-%m-%d")?;
    (0..DAYS)
        .map(|i| {
            Ok((start + chrono::Duration::days(i as i64))
                .format("%Y-%m-%d")
                .to_string())
        })
        .collect()
}
fn sha256(path: &PathBuf) -> Result<String> {
    let mut f = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 1024 * 256];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    let digest = h.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}
fn parse_positive(v: &str) -> Result<f64> {
    let n = v
        .parse::<f64>()
        .with_context(|| format!("invalid numeric close {v}"))?;
    if !n.is_finite() || n <= 0.0 {
        bail!("close must be positive and finite, got {v}")
    }
    Ok(n)
}
fn parse_nonnegative(v: &str) -> Result<f64> {
    let n = v
        .parse::<f64>()
        .with_context(|| format!("invalid numeric volume {v}"))?;
    if !n.is_finite() || n < 0.0 {
        bail!("invalid negative/non-finite volume {v}")
    }
    Ok(n)
}
fn completed_minute(value: AnyValue<'_>) -> Result<String> {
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

#[cfg(test)]
mod tests {
    #[test]
    fn basis_sign_and_units() {
        let spot = 100.0_f64;
        let perp = 101.0_f64;
        assert_eq!(perp - spot, 1.0);
        assert!(((perp / spot - 1.0) * 100.0 - 1.0).abs() < 1e-12);
        assert!(((perp / spot - 1.0) * 10_000.0 - 100.0).abs() < 1e-10);
        let discount = 99.0_f64;
        assert!(((discount / spot - 1.0) * 10_000.0 + 100.0).abs() < 1e-10)
    }
    #[test]
    fn completed_at_minute_end() {
        assert_eq!(
            super::completed_minute(polars::prelude::AnyValue::String("2025-11-18 00:00:00"))
                .unwrap(),
            "2025-11-18T00:01:00Z"
        )
    }
    #[test]
    fn rejects_zero_and_nonfinite_close() {
        assert!(super::parse_positive("0").is_err());
        assert!(super::parse_positive("NaN").is_err())
    }
}
