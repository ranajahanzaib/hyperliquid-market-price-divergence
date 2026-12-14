use anyhow::{Context, Result, bail};
use chrono::NaiveDate;
pub use reqwest::blocking::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::Duration,
};

pub const REPOSITORY: &str = "Hydromancer/hyperliquid-reservoir";
pub const REVISION: &str = "6b40203b4363771c26d4b1ecfda7dca92263e3d4";
pub const START: &str = "2025-11-18";
pub const DAYS: usize = 7;

#[derive(Debug, Deserialize)]
pub struct SourceEntry {
    pub path: String,
    pub size: Option<u64>,
    pub lfs: Option<SourceLfs>,
}

#[derive(Debug, Deserialize)]
pub struct SourceLfs {
    pub oid: String,
}

pub fn http_client() -> Result<Client> {
    Ok(Client::builder()
        .timeout(Duration::from_secs(1800))
        .user_agent("basis-observatory/0.1")
        .build()?)
}

pub fn date_partitions() -> Result<Vec<String>> {
    let start = NaiveDate::parse_from_str(START, "%Y-%m-%d")?;
    (0..DAYS)
        .map(|i| {
            Ok((start + chrono::Duration::days(i as i64))
                .format("%Y-%m-%d")
                .to_string())
        })
        .collect()
}

pub fn discover_partitions(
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

pub fn all_partitions(client: &Client, directory: &str) -> Result<Vec<SourceEntry>> {
    let url = format!(
        "https://huggingface.co/api/datasets/{REPOSITORY}/tree/{REVISION}/{directory}?recursive=false&expand=false"
    );
    let mut entries: Vec<SourceEntry> = client.get(url).send()?.error_for_status()?.json()?;
    entries.retain(|entry| entry.path.ends_with(".parquet"));
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(entries)
}

pub fn available_dates(client: &Client) -> Result<Vec<String>> {
    let entries = all_partitions(client, "candles_1m")?;
    let mut dates: Vec<String> = entries
        .into_iter()
        .filter_map(|entry| {
            entry
                .path
                .as_bytes()
                .windows(10)
                .find(|window| {
                    window[4] == b'-'
                        && window[7] == b'-'
                        && window
                            .iter()
                            .enumerate()
                            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
                })
                .and_then(|window| std::str::from_utf8(window).ok().map(str::to_owned))
        })
        .collect();
    dates.sort();
    dates.dedup();
    Ok(dates)
}

pub fn dates_between(start: &str, end: &str) -> Result<Vec<String>> {
    let first =
        NaiveDate::parse_from_str(start, "%Y-%m-%d").context("start date must use YYYY-MM-DD")?;
    let last =
        NaiveDate::parse_from_str(end, "%Y-%m-%d").context("end date must use YYYY-MM-DD")?;
    if last < first {
        bail!("end date must be on or after start date");
    }
    let days = (last - first).num_days();
    if days > 3660 {
        bail!("date range cannot exceed ten years");
    }
    (0..=days)
        .map(|offset| {
            Ok((first + chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string())
        })
        .collect()
}

pub fn download_partitions(
    client: &Client,
    jobs: &[(String, PathBuf, Option<u64>, Option<String>)],
    concurrency: usize,
) -> Result<Vec<String>> {
    if jobs.is_empty() {
        return Ok(Vec::new());
    }
    if concurrency == 0 || concurrency > 32 {
        bail!("download concurrency must be between 1 and 32");
    }
    let next = AtomicUsize::new(0);
    let results = Mutex::new(vec![None; jobs.len()]);
    thread::scope(|scope| {
        for _ in 0..concurrency.min(jobs.len()) {
            let client = client.clone();
            let next = &next;
            let results = &results;
            scope.spawn(move || {
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some((url, path, size, sha)) = jobs.get(index) else {
                        break;
                    };
                    let outcome = download_partition(&client, url, path, *size, sha.as_deref())
                        .map(str::to_owned)
                        .map_err(|error| format!("{error:#}"));
                    if let Ok(mut results) = results.lock() {
                        results[index] = Some(outcome);
                    }
                }
            });
        }
    });
    let mut output = Vec::with_capacity(jobs.len());
    for item in results
        .into_inner()
        .map_err(|_| anyhow::anyhow!("download result lock poisoned"))?
    {
        output.push(
            item.context("download worker did not return a result")?
                .map_err(anyhow::Error::msg)?,
        );
    }
    Ok(output)
}

pub fn total_size(entries: &[SourceEntry]) -> u64 {
    entries.iter().map(|e| e.size.unwrap_or(0)).sum()
}

pub fn download_partition(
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
    if dest.exists() && validate_partition(dest, expected_size, expected_sha).is_ok() {
        return Ok("reused");
    }
    if dest.exists() {
        fs::remove_file(dest).context("remove invalid cached partition")?;
    }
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
    if let Err(error) = validate_partition(dest, expected_size, expected_sha) {
        let _ = fs::remove_file(dest);
        return Err(error);
    }
    Ok("downloaded")
}

fn validate_partition(
    dest: &PathBuf,
    expected_size: Option<u64>,
    expected_sha: Option<&str>,
) -> Result<()> {
    let actual_size = fs::metadata(dest)?.len();
    if let Some(expected) = expected_size {
        if actual_size != expected {
            bail!("partition size mismatch: expected {expected}, got {actual_size}");
        }
    }
    if let Some(expected) = expected_sha {
        let actual = sha256(dest)?;
        if actual != expected {
            bail!("partition SHA-256 mismatch: expected {expected}, got {actual}");
        }
    }
    Ok(())
}

pub fn sha256(path: &PathBuf) -> Result<String> {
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

pub fn estimate() -> Result<()> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starter_window_has_seven_utc_days() {
        let dates = date_partitions().unwrap();
        assert_eq!(dates.len(), 7);
        assert_eq!(dates.first().unwrap(), "2025-11-18");
        assert_eq!(dates.last().unwrap(), "2025-11-24");
    }

    #[test]
    fn rejects_path_traversal_outside_raw_dir() {
        let client = http_client().unwrap();
        let bad = PathBuf::from("data/raw/../secret.parquet");
        assert!(download_partition(&client, "https://example.com", &bad, None, None).is_err());
    }
}
