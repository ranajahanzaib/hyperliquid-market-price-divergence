use anyhow::{Context, Result, bail};
use basis_engine::{AnalyticsConfig, Output, build_analytics, build_observations};
use chrono::Utc;
use clap::{Parser, Subcommand, ValueEnum};
use data_quality::{build_candle_quality_report, build_fill_quality_report, write_json_atomic};
use ingestion::{
    Client, REPOSITORY, REVISION, available_dates, date_partitions, dates_between,
    discover_partitions, download_partitions, estimate, http_client, sha256,
};
use instrument_registry::{Pair, eligible_starter_pairs, load_registry};
use normalization::{completed_minute, fill_minute_bucket, parse_nonnegative, parse_positive};
use polars::prelude::*;
use price_alignment::{AlignedCandles, Candle, insert_aligned_leg};
use std::{
    collections::HashMap,
    fs::{self, File},
    path::PathBuf,
};
use volume_engine::{
    FillOutput, FillPairMinute, finalize_fill_observations, is_exceptional_direction, record_fill,
};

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
    Ingest {
        #[arg(long, value_enum, default_value_t = Profile::Starter)]
        profile: Profile,
        #[arg(long)]
        start_date: Option<String>,
        #[arg(long)]
        end_date: Option<String>,
        #[arg(long, action = clap::ArgAction::Append)]
        market: Vec<String>,
        #[arg(long, action = clap::ArgAction::Append)]
        venue: Vec<String>,
        #[arg(long, default_value_t = 4)]
        concurrency: usize,
        #[arg(long)]
        max_download_gb: Option<u64>,
        #[arg(long)]
        yes: bool,
        #[arg(long)]
        estimate_only: bool,
        #[arg(long)]
        candles_only: bool,
    },
    IngestStarter {
        #[arg(long)]
        candles_only: bool,
    },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, ValueEnum)]
enum Profile {
    #[default]
    Starter,
    Standard,
    Full,
}

fn main() -> Result<()> {
    match Cli::parse().command {
        Command::Estimate => estimate(),
        Command::IngestStarter { candles_only } => ingest_starter(candles_only),
        Command::Ingest {
            profile,
            start_date,
            end_date,
            market,
            venue,
            concurrency,
            max_download_gb,
            yes,
            estimate_only,
            candles_only,
        } => ingest_profile(
            profile,
            start_date,
            end_date,
            market,
            venue,
            concurrency,
            max_download_gb,
            yes,
            estimate_only,
            candles_only,
        ),
    }
}

fn ingest_profile(
    profile: Profile,
    start: Option<String>,
    end: Option<String>,
    markets: Vec<String>,
    venues: Vec<String>,
    concurrency: usize,
    max_download_gb: Option<u64>,
    yes: bool,
    estimate_only: bool,
    candles_only: bool,
) -> Result<()> {
    if concurrency == 0 || concurrency > 32 {
        bail!("--concurrency must be between 1 and 32");
    }
    let client = http_client()?;
    let dates = match profile {
        Profile::Starter => date_partitions()?,
        Profile::Standard => dates_between(
            start
                .as_deref()
                .context("standard profile requires --start-date")?,
            end.as_deref()
                .context("standard profile requires --end-date")?,
        )?,
        Profile::Full => {
            let available = available_dates(&client)?;
            let first = start.unwrap_or_else(|| available.first().cloned().unwrap_or_default());
            let last = end.unwrap_or_else(|| available.last().cloned().unwrap_or_default());
            let range = dates_between(&first, &last)?;
            let known: std::collections::HashSet<_> = available.into_iter().collect();
            if range.iter().any(|date| !known.contains(date)) {
                bail!(
                    "full profile date range includes partitions missing from the pinned revision"
                );
            }
            range
        }
    };
    let mut pairs = eligible_starter_pairs(load_registry("config/pairs.json")?)?;
    if !markets.is_empty() {
        pairs.retain(|pair| {
            markets.iter().any(|market| {
                [
                    pair.id.as_str(),
                    pair.asset.as_str(),
                    pair.spot.as_str(),
                    pair.perp.as_str(),
                ]
                .iter()
                .any(|value| value.eq_ignore_ascii_case(market))
            })
        });
    }
    if !venues.is_empty()
        && venues
            .iter()
            .any(|venue| !venue.eq_ignore_ascii_case("hyperliquid"))
    {
        bail!("the pinned source provides native Hyperliquid perpetual fills only");
    }
    if pairs.is_empty() {
        bail!("no accepted instrument pairs match the requested filters");
    }
    let mut entries = discover_partitions(&client, "candles_1m", &dates)?;
    if !candles_only {
        entries.extend(discover_partitions(&client, "fills_spot", &dates)?);
        entries.extend(discover_partitions(
            &client,
            "fills_perp/hyperliquid",
            &dates,
        )?);
    }
    if entries
        .iter()
        .any(|entry| entry.size.is_none() && !PathBuf::from("data/raw").join(&entry.path).exists())
    {
        bail!(
            "source partition sizes are incomplete; refusing to enforce a storage limit from an uncertain estimate"
        );
    }
    let bytes: u64 = entries
        .iter()
        .map(|entry| {
            let path = PathBuf::from("data/raw").join(&entry.path);
            if path.exists() {
                0
            } else {
                entry.size.unwrap_or(0)
            }
        })
        .sum();
    let current_raw_bytes = directory_bytes(PathBuf::from("data/raw").as_path())?;
    let projected_raw_bytes = current_raw_bytes.saturating_add(bytes);
    println!(
        "Estimate: {} partitions, {} MB remaining download, {} MB projected raw storage ({} UTC days)",
        entries.len(),
        bytes / 1_000_000,
        projected_raw_bytes / 1_000_000,
        dates.len()
    );
    if let Some(limit) = max_download_gb {
        if projected_raw_bytes > limit.saturating_mul(1_000_000_000) {
            bail!("projected raw storage exceeds --max-download-gb={limit}");
        }
    }
    if profile == Profile::Full && max_download_gb.is_none() {
        bail!("estimate shown; full profile requires --max-download-gb before execution");
    }
    if estimate_only {
        return Ok(());
    }
    if profile == Profile::Full && !yes {
        bail!("full profile requires explicit --yes");
    }
    ingest_range(candles_only, dates, pairs, concurrency)
}

fn directory_bytes(path: &std::path::Path) -> Result<u64> {
    if !path.exists() {
        return Ok(0);
    }
    let mut total = 0u64;
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let metadata = entry.metadata()?;
        total = total.saturating_add(if metadata.is_dir() {
            directory_bytes(&entry.path())?
        } else {
            metadata.len()
        });
    }
    Ok(total)
}

fn ingest_starter(candles_only: bool) -> Result<()> {
    estimate()?;
    let dates = date_partitions()?;
    let pairs = eligible_starter_pairs(load_registry("config/pairs.json")?)?;
    ingest_range(candles_only, dates, pairs, 4)
}

fn ingest_range(
    candles_only: bool,
    dates: Vec<String>,
    pairs: Vec<Pair>,
    concurrency: usize,
) -> Result<()> {
    fs::create_dir_all("data/raw/candles_1m")?;
    fs::create_dir_all("data/metadata")?;

    let client = http_client()?;
    let candle_partitions = discover_partitions(&client, "candles_1m", &dates)?;
    let candle_jobs: Vec<_> = candle_partitions
        .iter()
        .map(|entry| {
            let url = format!(
                "https://huggingface.co/datasets/{REPOSITORY}/resolve/{REVISION}/{}",
                entry.path
            );
            let dest = PathBuf::from("data/raw").join(&entry.path);
            (
                url,
                dest,
                entry.size,
                entry.lfs.as_ref().map(|lfs| lfs.oid.clone()),
            )
        })
        .collect();
    let candle_statuses = download_partitions(&client, &candle_jobs, concurrency)?;
    let candle_status_by_path: HashMap<_, _> = candle_partitions
        .iter()
        .zip(candle_statuses)
        .map(|(entry, status)| (entry.path.clone(), status))
        .collect();
    let mut provenance = Vec::new();
    let mut paired = AlignedCandles::new();
    let mut total_source_rows = 0usize;
    let mut invalid_prices = 0usize;
    let mut invalid_volumes = 0usize;
    let mut duplicate_legs = 0usize;
    let mut excluded_outcomes = 0usize;

    let (by_spot, by_perp) = index_pairs(&pairs);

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
        let download_status = candle_status_by_path
            .get(&source_path)
            .context("download status missing")?;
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
                let inserted = insert_aligned_leg(
                    &mut paired,
                    &p.id,
                    &minute,
                    is_spot,
                    Candle { close, volume },
                );
                if !inserted {
                    duplicate_legs += 1;
                    duplicate_legs_file += 1;
                }
            }
        }

        provenance.push(serde_json::json!({
            "dataset": "candles_1m",
            "source_file": url,
            "partition_date": date,
            "venue": "all",
            "retrieved_at": Utc::now().to_rfc3339(),
            "sha256": checksum,
            "source_sha256": expected_sha,
            "bytes": bytes,
            "row_count": row_count,
            "source_revision": REVISION,
            "schema_version": "reservoir-candles_1m-v1",
            "download_status": download_status,
            "processing_status": "processed",
            "validation_errors": {
                "nonpositive_or_nonfinite_prices": invalid_prices_file,
                "invalid_volumes": invalid_volumes_file,
                "duplicate_matched_legs": duplicate_legs_file
            }
        }));
        write_json_atomic("data/metadata/ingestion_manifest.json", &provenance, true)?;
    }

    let (observations, actual_pairs) = build_observations(&paired, &pairs)?;
    let analytics_config = AnalyticsConfig::default();
    let analytics = build_analytics(&observations, analytics_config)?;
    let (fill_output, fill_manifest, fill_quality) = if candles_only {
        (
            None,
            Vec::new(),
            serde_json::json!({
                "status": "not_ingested",
                "reason": "--candles-only was selected"
            }),
        )
    } else {
        let (result, manifests, quality) = ingest_fill_partitions(
            &client,
            &dates,
            &actual_pairs,
            &paired,
            &provenance,
            concurrency,
        )?;
        write_json_atomic("data/processed/fills.json", &result, false)?;
        (Some(result), manifests, quality)
    };

    let output = Output {
        schema_version: 2,
        algorithm_version: "basis-candles-rolling-analytics-v2".into(),
        revision: REVISION.into(),
        source: format!("https://huggingface.co/datasets/{REPOSITORY}"),
        retrieved_at: Utc::now().to_rfc3339(),
        start_date: dates.first().unwrap().clone(),
        end_date: dates.last().unwrap().clone(),
        alignment: "same completed 1-minute UTC candle interval; each close is available at minute end; missing intervals are not filled".into(),
        analytics_config,
        observations,
        analytics,
        pairs: actual_pairs,
    };

    let obs_len = output.observations.len();
    let pairs_len = output.pairs.len();
    write_json_atomic("data/processed/basis.json", &output, false)?;

    let combined_manifest: Vec<_> = provenance.into_iter().chain(fill_manifest).collect();
    write_json_atomic(
        "data/metadata/ingestion_manifest.json",
        &combined_manifest,
        true,
    )?;

    let candle_quality = build_candle_quality_report(
        REVISION,
        total_source_rows,
        obs_len,
        pairs_len,
        excluded_outcomes,
        invalid_prices,
        invalid_volumes,
        duplicate_legs,
    );
    write_json_atomic("data/metadata/quality-report.json", &candle_quality, true)?;
    write_json_atomic(
        "data/metadata/fill-quality-report.json",
        &fill_quality,
        true,
    )?;

    println!(
        "Published {obs_len} matched observations across {pairs_len} observed pairs. Output: data/processed/basis.json"
    );
    if obs_len == 0 {
        println!(
            "No matched observations were present in this date range; registry candidates do not prove historical market listings."
        );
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
    candles: &AlignedCandles,
    candle_manifest: &[serde_json::Value],
    concurrency: usize,
) -> Result<(FillOutput, Vec<serde_json::Value>, serde_json::Value)> {
    let spot_partitions = discover_partitions(client, "fills_spot", dates)?;
    let perp_partitions = discover_partitions(client, "fills_perp/hyperliquid", dates)?;
    let mut files = Vec::new();
    files.extend(spot_partitions.into_iter().map(|e| (e, true)));
    files.extend(perp_partitions.into_iter().map(|e| (e, false)));

    let jobs: Vec<_> = files
        .iter()
        .map(|(entry, _)| {
            let url = format!(
                "https://huggingface.co/datasets/{REPOSITORY}/resolve/{REVISION}/{}",
                entry.path
            );
            let dest = PathBuf::from("data/raw").join(&entry.path);
            (
                url,
                dest,
                entry.size,
                entry.lfs.as_ref().map(|lfs| lfs.oid.clone()),
            )
        })
        .collect();
    let statuses = download_partitions(client, &jobs, concurrency)?;
    let status_by_path: HashMap<_, _> = files
        .iter()
        .zip(statuses)
        .map(|((entry, _), status)| (entry.path.clone(), status))
        .collect();

    let mut aggregates = HashMap::<(String, String), FillPairMinute>::new();
    let mut manifest = Vec::new();
    let mut source_rows = 0usize;
    let mut selected_crossed_rows = 0usize;
    let mut invalid_rows = 0usize;
    let mut exceptional_rows = 0usize;

    let (by_spot, by_perp) = index_pairs(pairs);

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
        let download_status = status_by_path
            .get(&source_path)
            .context("download status missing")?;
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
            if is_exceptional_direction(direction.as_ref()) {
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
            if !(price * size).is_finite() {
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
                record_fill(side, price, size);
            }
        }

        manifest.push(serde_json::json!({
            "dataset": if is_spot { "fills_spot" } else { "fills_perp" },
            "source_file": url,
            "partition_date": date,
            "venue": if is_spot { "spot" } else { "hyperliquid" },
            "retrieved_at": Utc::now().to_rfc3339(),
            "sha256": checksum,
            "source_sha256": expected_sha,
            "bytes": bytes,
            "source_row_count": file_rows,
            "selected_crossed_rows": frame.height(),
            "exceptional_execution_rows_excluded": exceptional_file,
            "source_revision": REVISION,
            "schema_version": "reservoir-fills-v1",
            "download_status": download_status,
            "processing_status": "processed",
            "counting_convention": "crossed=true",
            "validation_errors": { "invalid_price_or_size": invalid_file }
        }));
        let checkpoint: Vec<_> = candle_manifest
            .iter()
            .cloned()
            .chain(manifest.iter().cloned())
            .collect();
        write_json_atomic("data/metadata/ingestion_manifest.json", &checkpoint, true)?;
    }

    let (observations, recon) = finalize_fill_observations(aggregates, pairs, candles)?;
    let quality = build_fill_quality_report(
        REVISION,
        source_rows,
        selected_crossed_rows,
        exceptional_rows,
        invalid_rows,
        observations.len(),
        &recon,
    );
    let output = FillOutput {
        schema_version: 1,
        algorithm_version: "crossed-fill-aggregates-v1".into(),
        revision: REVISION.into(),
        method: "crossed=true fills; size is base quantity; price*size is quote notional in USDC; VWAP comparison uses same completed UTC minute and requires at least three fills on each side".into(),
        minimum_vwap_executions_per_leg: 3,
        observations,
    };
    Ok((output, manifest, quality))
}

fn index_pairs<'a>(
    pairs: &'a [Pair],
) -> (HashMap<&'a str, Vec<usize>>, HashMap<&'a str, Vec<usize>>) {
    let mut by_spot: HashMap<&'a str, Vec<usize>> = HashMap::new();
    let mut by_perp: HashMap<&'a str, Vec<usize>> = HashMap::new();
    for (ix, p) in pairs.iter().enumerate() {
        by_spot.entry(p.spot.as_str()).or_default().push(ix);
        by_perp.entry(p.perp.as_str()).or_default().push(ix);
    }
    (by_spot, by_perp)
}
