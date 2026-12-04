# Starter ingestion

The CLI pins the Reservoir revision and derives the seven UTC dates beginning 2025-11-18. `basis estimate` discovers the actual daily Parquet partitions through the Hugging Face dataset tree API and reports file counts and compressed bytes before transfer. The current estimate is about 33 MB for candles and 3.26 GB for all 14 spot/native-perpetual fill partitions. Fill partitions are whole-day files, so market filtering happens locally after download.

Run `make ingest-starter` to fetch candles and fills, or `make ingest-candles` for candle-only analysis. Downloads are stored in `data/raw` and reused on later invocations. Each downloaded file is checked against the source size and LFS SHA-256 when available. Outputs are atomically published under `data/processed`; per-file provenance and quality reports go under `data/metadata`. Generated data is gitignored.

## Current limits

The CLI supports only the bounded starter window. Standard date, market, and venue filters; concurrent or resumable downloads; full-archive controls; normalized Parquet rollups; and DuckDB build/query commands are not available. The CLI does not process the full archive or produce a production-scale warehouse.
