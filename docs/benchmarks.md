# Benchmark suite

Run the opt-in suite from the repository root:

```sh
make benchmark
```

It builds a separate Rust package in `crates/benchmarks`, so normal application builds do not link DuckDB. The package lockfile pins the benchmark dependencies. `BENCH_ROWS` sets fixture size (default `250000`) and `BENCH_ITERATIONS` sets total runs (default `7`, with two warm-ups and at least three measured samples).

The fixture is generated deterministically and written to temporary Parquet outside the timed sections. The Polars workload lazily scans the Parquet file, filters half the pair IDs, calculates basis points, and writes the projected output. Its timing includes scan, filter, calculation, collection, and output write. The DuckDB workload reads the same Parquet file, filters the same half of the pair IDs, groups by pair and minute, and calculates row counts, mean basis, and volume. Its timing includes file scan and query execution. Both report median latency and input rows per second. Download and fixture-generation time are excluded.

## Sample measurement

Measured with `BENCH_ROWS=2000000` and `BENCH_ITERATIONS=7` on Darwin 27.2 arm64 with rustc 1.99.1, Polars 0.55.2, and DuckDB 1.20001.0:

| Workload | Input fixture | Median latency | Input throughput |
| --- | ---: | ---: | ---: |
| Polars lazy ingestion/filter/derive/write | 2,000,000 rows, 2,083,803-byte Parquet file | 82.486 ms | 24,246,514 rows/s |
| DuckDB grouped analytical query | 2,000,000 rows, same Parquet file | 33.561 ms | 59,592,314 rows/s |

This is one local run on a small generated fixture, not the actual historical archive. Filesystem cache state, hardware, compiler, and dependency versions affect results. Use the printed output for measurements on the current machine; do not extrapolate these values into archive-wide guarantees.
