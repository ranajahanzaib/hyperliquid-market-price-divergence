# Basis Observatory

**Understand the divergence between spot and perpetual markets.** Basis Observatory is a historical market microstructure research platform for comparing Hyperliquid spot markets with economically compatible perpetual contracts.

It is designed for historical analysis. It is not an exchange, trading bot, portfolio tracker, or live alert service.

![Basis Observatory market overview dashboard](docs/screenshots/overview.png)

## Included capabilities

The current implementation includes:

- Rust ingestion CLI using Polars to read the published one-minute Parquet candles.
- A seven-day, pinned-revision starter window with atomic downloads and a SHA-256 provenance manifest.
- A versioned candidate mapping registry derived from official Hyperliquid `spotMeta` and `meta` snapshots.
- HYPE `@107` and canonical PURR/USDC are accepted for the starter; other numeric spot IDs remain unresolved until dated metadata confirms their historical identity.
- Synchronized completed one-minute basis calculations plus log basis, time-windowed rolling statistics, and premium/discount phase analytics in the generated snapshot; missing intervals are not filled.
- Crossed-fill volume aggregates, descriptive basis statistics, and configurable absolute-basis event episodes.
- A Go REST API and a responsive dark-first Next.js dashboard with price, basis, volume, and distribution charts, methodology notes, market search, and explicit data-availability states.

Cross-venue comparisons, prior-only statistical event detectors, alert replay, persistent watchlists, and several research pages are outside the current release. The interface reports unavailable data rather than presenting fabricated results.

## Dashboard views

| View                    | Description                                                                                                     |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Basis Terminal**      | Synchronized spot and perpetual close prices with signed basis in `bps`, `%`, or absolute units.                |
| **Market Explorer**     | Candidate spot/perpetual mappings, search filtering, and `accepted` vs. `unresolved` verification status.       |
| **Divergence Events**   | Threshold-based absolute-basis episodes with duration, right-censoring status, and UTC event inspection charts. |
| **Volume Intelligence** | Crossed-fill execution counts, base quantities, USDC quote notionals, and eligible same-minute VWAP basis.      |
| **Statistical Lab**     | Population moments, empirical quantiles, zero crossings, and a 32-bin basis distribution histogram.             |

<details>
<summary>View additional dashboard screenshots</summary>

### Basis Terminal

![Basis Terminal](docs/screenshots/basis-terminal.png)

### Market Explorer

![Market Explorer](docs/screenshots/market-explorer.png)

### Divergence Events

![Divergence Events](docs/screenshots/divergence-events.png)

### Volume Intelligence

![Volume Intelligence](docs/screenshots/volume-intelligence.png)

### Statistical Lab

![Statistical Lab](docs/screenshots/statistical-lab.png)

</details>

## Architecture

```text
Hydromancer Reservoir (pinned snapshot)      Hyperliquid order-book feeds (future, optional)
             │                                               │
             ▼                                               ▼
     Rust + Polars ingestion                         Order-book adapters
             │                                               │
             ├── raw Parquet + provenance                     └── normalized snapshots
             ▼                                                      │
     completed-candle basis + crossed-fill aggregates               ▼
     (local JSON; gitignored)                         executable-basis extension
             │                                         (separate from core API)
             ├───────────────────────┐
             ▼                       ▼
       Go REST API :8080       Next.js dashboard :3000 (ECharts)
```

The core build reads the historical `candles_1m` dataset and optionally the spot/perpetual fill datasets. It has no order-book dependency. The optional order-book interface and its data-quality requirements are described in [docs/orderbook-extension.md](docs/orderbook-extension.md). The diagram describes the current data flow and a proposed extension boundary; the order-book adapters and executable-basis calculations are not implemented.

## Requirements

- Rust and Cargo
- Go
- Node.js and pnpm

## Setup

```sh
make setup
```

The starter profile uses seven complete UTC days, November 18–24, 2025. Run an estimate first:

```sh
make estimate
```

The seven candle partitions are approximately 33 MB compressed. The seven spot and seven native-perpetual fill partitions are approximately 3.26 GB compressed in total. The full starter downloads and checksum-validates these complete-day partitions, then filters them locally to the accepted markets. Run `make ingest-candles` for the small candle-only option.

```sh
make ingest-starter
```

For a custom Standard date range, market filters and concurrent downloads, use `make ingest ARGS='--profile standard --start-date YYYY-MM-DD --end-date YYYY-MM-DD --market HYPE --venue hyperliquid --max-download-gb 5'`. Full archive ingestion is opt-in: first run `make ingest ARGS='--profile full --estimate-only --max-download-gb <limit>'`, then provide `--profile full --max-download-gb <limit> --yes` to start. Completed, checksum-verified partitions are reused after an interrupted run.

The CLI downloads from immutable revision `6b40203b4363771c26d4b1ecfda7dca92263e3d4`, validates source schemas, checks file sizes and SHA-256 hashes, and writes local outputs to `data/processed/basis.json` and `data/processed/fills.json`. Fill analytics count only `crossed=true`, exclude exceptional liquidation/ADL/vault directions, express size in base-token units and notional in USDC, and calculate same-minute VWAP basis only with at least three ordinary fills on each side. Raw data and generated outputs are excluded from Git.

## Run locally

In two terminals:

```sh
make api
```

```sh
make web
```

Open <http://localhost:3000>. The API listens on <http://localhost:8080>. If the starter dataset has not been processed, the app shows an explicit empty state. To customize settings (such as alternate ports), copy `.env.example` to `.env` and export its values in each terminal before starting a service:

```sh
set -a
. ./.env
set +a
```

## API

The API listens on `http://localhost:8080` by default. Its machine-readable OpenAPI 3.1 contract is [apps/api/openapi.yaml](apps/api/openapi.yaml). All routes are read-only `GET` endpoints. JSON endpoints return `application/json`; CSV export returns `text/csv`. Missing datasets are represented by explicit `available: false` responses (or `503` for readiness), never by synthetic zero-valued observations. Invalid query parameters return `400`.

| Endpoint | Purpose and response |
| --- | --- |
| `GET /healthz` | Process liveness: `{"status":"ok"}`. Does not require data. |
| `GET /readyz` | Readiness: `200` with status and observation count when basis data is loaded; `503` when unavailable. |
| `GET /api/v1/overview` | Availability, source revision, as-of time, pair/observation counts, mean signed and absolute basis (bps), and the observed series. |
| `GET /api/v1/markets` | Candidate mapping rows enriched with observed count, latest prices/basis/time, and mean basis when data exists. |
| `GET /api/v1/instruments` | Candidate instrument registry items and total. |
| `GET /api/v1/instrument-mappings` | Mapping candidates, evidence, and the current-metadata historical validity limitation. |
| `GET /api/v1/coverage` | Revision, as-of time, observation/pair counts, alignment method, loaded and un-ingested datasets, exclusions, and mapping limitation. |
| `GET /api/v1/pairs/{id}/basis?limit=1000` | Latest observations for the pair, total count, unit, and formula. `limit` is 1–5000 (default 1000). |
| `GET /api/v1/pairs/{id}/statistics` | Population statistics and empirical quantiles for observed synchronized closes, or an explicit unavailable response. |
| `GET /api/v1/pairs/{id}/volume?limit=5000` | Crossed-fill counts, base quantities, USDC notionals, VWAP and execution-size statistics, ratios, shares, and eligible same-minute VWAP basis. `limit` is 1–5000 (default 5000). |
| `GET /api/v1/events?detector=rolling_z_score&threshold=3&lookback=120&min_history=30` | Prior-only absolute-basis, rolling z-score, historical percentile, robust MAD, rapid expansion/contraction, or unusual volume divergence episodes. Also accepts `min_duration_minutes` (1–10080, default 10) and optional `pair_id`. The legacy absolute detector accepts `threshold_bps` (greater than 0 and at most 10000). See [event detector definitions](apps/api/docs/event-detection.md). |
| `GET /api/v1/sources` | Dataset source, license, immutable revision, snapshot range, and loaded/un-ingested datasets. |
| `GET /api/v1/exports/markets` | Candidate mapping CSV with asset, markets, venue, quote, status, and evidence. |

Pair IDs are the registry `id` values. Path segments must be URL-encoded when they contain reserved characters. The API currently reads local JSON snapshots; it does not expose alert mutation, order execution, or live market data. The documented response shapes and validation bounds are in the OpenAPI file; implementation-specific methodology and unavailable states are included in each operation's description.

## Configuration and trusted-local deployment

The default setup is intended for a developer-controlled machine or a trusted private network. The API and web server bind to all container interfaces in Docker Compose, and Compose publishes ports `8080` and `3000` on the host. The API has security headers and allows only the configured `CORS_ORIGIN`, but it has no authentication or authorization. CORS is a browser policy, not an access control boundary. Do not expose either service directly to the public internet. For shared or public deployment, place them behind an authenticated, TLS-terminating reverse proxy and add authorization, request limits, and operational monitoring; mutable alert/settings APIs would also require per-user authorization if added.

Compose mounts `data/` and `config/` read-only into the API container. Keep downloaded data and local environment files on trusted storage, do not commit credentials, and restrict host/firewall access to the local users who should see the historical dataset. The application does not request wallet keys or exchange credentials. To change local ports and paths, use `.env.example`; `API_ADDR` controls the API listener and `CORS_ORIGIN` must match the browser origin. `BASIS_DATA_FILE`, `BASIS_FILL_DATA_FILE`, and `PAIR_REGISTRY_FILE` select the API's local inputs. The frontend's `NEXT_PUBLIC_API_URL` is public browser configuration and must not contain secrets.

## Methodology

See the detailed notes on [ingestion](docs/ingestion.md), [instrument mapping](docs/instrument-mapping.md), [temporal alignment](docs/temporal-alignment.md), [basis calculations](docs/basis-calculations.md), and [data quality](docs/data-quality.md).

For spot close `S` and perpetual close `P` from the same completed one-minute UTC interval:

- Absolute basis: `P - S`
- Percentage basis: `(P / S - 1) × 100`
- Basis points: `(P / S - 1) × 10,000`

Positive values indicate a perpetual premium; negative values indicate a discount. Candle timestamps in source data identify the interval start; the implementation reports the close at interval end. Only intervals with a valid spot and perpetual close are compared. Missing rows remain missing.

The current registry snapshot was retrieved from official Hyperliquid metadata on December 4, 2026. Matching requires a shared base token ID, an exact USDC quote token, and a native perpetual symbol with the same identity. It is a current metadata candidate registry and does not establish historical listing dates or historical mapping validity. Instrument eligibility needs time-aware evidence before broader historical conclusions.

Historical executed prices are not necessarily simultaneously executable. A candle can aggregate trades from different moments in the same minute. Low-liquidity spot markets can make basis look stale. The observed basis is not arbitrage profit: fees, slippage, funding, execution risk, and transfer constraints are not included. The dataset is a dated historical snapshot; marks and oracle prices are not substituted for executed market prices.

## Source and attribution

Market data: [Hydromancer Hyperliquid Reservoir](https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Dataset revision and per-file checksums are recorded in local ingestion metadata. Official instrument metadata is sourced from Hyperliquid's public [Info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint) and [asset ID documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids).

## Data Attribution

The Reservoir dataset has its own CC BY 4.0 license and attribution requirements; those terms apply to the data, not to this repository's source code.

## Development checks

```sh
make test
make test-e2e
make build
make validate
```

`make test` runs the Rust analytical fixtures, Go API and alert tests, frontend unit tests, and TypeScript checks. `make test-e2e` builds the web app, installs Chromium, and runs Playwright against the API and production web server using a small, attributed sample of the real processed starter data. Production builds and configuration validation are available through `make build` and `make validate`. Run `make benchmark` separately for the opt-in measured ingestion/query workloads described below.

## Benchmarks

Run `make benchmark` to build and execute the opt-in Rust/Polars ingestion and DuckDB query benchmarks. The deterministic fixture is generated locally; `BENCH_ROWS` changes its row count and `BENCH_ITERATIONS` changes the total iteration count (the first two runs are warm-ups). The command reports the measured median latency and input rows per second. See [docs/benchmarks.md](docs/benchmarks.md) for the benchmark workload and one measured run. Synthetic fixture results are machine-specific and must not be read as performance guarantees for the full Reservoir archive.

## License & Custom Work

[![Hire me](https://img.shields.io/badge/Open%20to%20work-work%40withrana.com-brightgreen)](mailto:work@withrana.com) [![LinkedIn](https://img.shields.io/badge/LinkedIn-workwithrana-0A66C2?style=flat&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/workwithrana)
[![Upwork](https://img.shields.io/badge/Upwork-Hire%20Me-14A800?style=flat&logo=upwork&logoColor=white)](https://www.upwork.com/freelancers/~01bbcf6edb91a8df5f)
[![Contra](https://img.shields.io/badge/Contra-Hire%20Me-000000?style=flat)](https://contra.com/ranajahanzaib/)

**License:** MIT, see [LICENSE](LICENSE). Free for personal, academic, and commercial use.

**Author:** Rana Jahanzaib

**Need this built for your stack?** Email me what you're working on: work@withrana.com

Alert rules, historical replay results, watchlists, and local preferences are stored in SQLite. Configure the database with `ALERT_DB_PATH`; Docker Compose uses a persistent named volume. See [docs/alerts.md](apps/api/docs/alerts.md) for the endpoints and replay conditions.
