# Optional order-book executable-basis extension

## Boundary

The core application calculates historical basis from completed candle closes and optional crossed-fill aggregates. It must remain installable, buildable, and usable when neither `orderbooks_spot` nor `orderbooks_perps` is present. Order-book analysis is a separate, optional module: it must not change candle-derived basis, silently fall back to candle prices, or make an executable-price claim from a single market leg.

This document specifies an integration contract for a future adapter. It does not claim that the source dataset currently publishes either order-book dataset, define undocumented source columns, or implement an adapter. An adapter must discover and validate the actual source schema and revision before producing normalized records.

## Normalized snapshot contract

Each adapter emits immutable snapshots with at least these logical fields:

| Field | Meaning |
| --- | --- |
| `instrument_id` | Versioned canonical registry ID; retain original market class, venue, and market identifier in provenance. |
| `observed_at` | UTC timestamp for the observation, with source precision preserved. |
| `sequence` | Source sequence/version when available; absent values remain explicitly unknown. |
| `side` | `bid` or `ask`. |
| `level` | Zero-based depth rank within the side. |
| `price` | Positive finite price in the instrument's documented quote units. |
| `quantity` | Positive finite size in the instrument's documented base/contract units. |
| `source_revision` | Immutable dataset or feed revision. |
| `source_file` | Original partition/object reference. |
| `checksum` | Source checksum when available. |

The adapter also supplies instrument metadata needed to normalize quantity, price, and quote currency: contract multiplier, base identity, quote identity, venue, and listing/mapping validity where evidenced. Unknown values are retained as unknown and make the affected comparison ineligible; they are not inferred from similar symbols.

## Join and calculation rules

An executable comparison requires a verified spot/perpetual mapping, compatible price denomination, and synchronized snapshots within a configured maximum age. Both legs must be available at or before the evaluation time. Never use a future book or unrestricted nearest-neighbor matching. Preserve each leg's observation time, age, and sequence so consumers can inspect synchronization quality.

For a target base quantity `q`, the adapter or analytical module walks the spot asks to estimate the cost to buy spot and the perpetual bids to estimate proceeds from selling the perpetual. The reverse direction walks spot bids and perpetual asks. Each side must have enough eligible depth to fill the same normalized quantity after contract multiplier conversion. If depth is insufficient, report the result unavailable; do not extrapolate beyond the book.

Report gross two-leg differences separately by direction and requested size. If fee, funding, or execution-cost inputs are unavailable, label the result gross and omit net profitability claims. Record the fee schedule/source and calculation version when costs are applied. No result is a fill guarantee: snapshots can be stale, liquidity can disappear, and this research application does not route orders.

## Suggested adapter interface

The implementation should expose a small boundary equivalent to:

```text
discover(source, date_range) -> partitions + schema + revision
read(partition) -> validated raw snapshots
normalize(raw, registry_version) -> normalized snapshots + quality report
compare(spot_snapshots, perp_snapshots, sizes, staleness_limit) -> executable basis results
```

Discovery, parsing, normalization, and analysis remain independently testable. Keep source-specific names and schemas inside adapters. The normalized contract is the stable interface to the optional analysis module. The module should publish versioned results atomically and include source revisions, registry version, calculation version, quality exclusions, and coverage interval in its manifest.

## Data quality and tests

Reject or classify invalid timestamps, non-finite/non-positive prices, non-positive quantities, duplicate levels, crossed books, sequence regressions, missing sides, stale legs, insufficient depth, incompatible quotes, unresolved mappings, and uncertain multipliers. Report excluded counts and reasons. Do not repair a crossed or incomplete book silently.

Fixtures should cover synchronized and stale legs, different quote units, multiplier normalization, missing/insufficient depth, duplicate and crossed levels, sequence gaps, and both executable directions. Assert that results use no future observation and that absent order-book inputs leave the core build and candle-basis results unchanged.

## Dependency policy

Order-book files and adapter dependencies are optional extras. Core setup, starter ingestion, API startup, and dashboard operation must not fetch or require them. When no eligible snapshots are installed, the extension reports unavailable coverage. No synthetic books or candle-derived substitutes are permitted.
