use anyhow::{Context, Result, bail};
use chrono::NaiveDate;
pub use reqwest::blocking::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    path::PathBuf,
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
