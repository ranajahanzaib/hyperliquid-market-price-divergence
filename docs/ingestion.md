# Ingestion profiles

The Starter profile pins the Reservoir revision and uses the seven UTC dates beginning 2025-11-18. `basis estimate` discovers the actual daily Parquet partitions through the Hugging Face dataset tree API and reports file counts and compressed bytes before transfer. The starter estimate is about 33 MB for candles and 3.26 GB for all 14 spot/native-perpetual fill partitions. Fill partitions are whole-day files, so market filtering happens locally after download.

Run `make ingest-starter` to fetch the starter window or `make ingest-candles` for candle-only analysis. Standard ingestion accepts an explicit UTC range and repeated market and venue filters:

```sh
make ingest ARGS='--profile standard --start-date 2025-11-18 --end-date 2025-11-24 --market HYPE --venue hyperliquid --concurrency 4 --max-download-gb 5'
```

The full profile discovers the available date range in the pinned source revision. Run estimate-only first, review the projected raw storage, then explicitly authorize the transfer with the same ceiling:

```sh
make ingest ARGS='--profile full --estimate-only --max-download-gb 250'
make ingest ARGS='--profile full --max-download-gb 250 --yes'
```

Full-profile runs are limited to accepted instrument mappings and the native Hyperliquid perpetual partition currently published by the source. The CLI rejects other venue filters rather than claiming unsupported data. Each run reports the partition count and compressed storage estimate before transfer. Downloads run concurrently (1–32 workers), each partition is written atomically, and complete verified files are reused on restart. The ingestion manifests are atomically refreshed as each partition is processed, so interrupted runs retain completed partition records.

Downloads are checked against the source size and LFS SHA-256 when available. Outputs are atomically published under `data/processed`; quality reports go under `data/metadata`. Generated data is gitignored.

## Current limits

The CLI processes source partitions into the existing JSON analytics outputs. It does not produce the normalized Parquet warehouse or DuckDB snapshot described in the storage and API issues.
