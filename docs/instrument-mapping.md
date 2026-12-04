# Instrument mapping

## Evidence used

The checked-in candidate registry under `config/pairs.json` was generated from snapshots of Hyperliquid's public `spotMeta` and native `meta` Info endpoint responses, retrieved on 2026-12-04. Spot pair token indices are resolved through `spotMeta.tokens`. The HYPE `@107` mapping is included because the project brief explicitly identifies it as HYPE/USDC; canonical `PURR/USDC` is included by its explicit pair symbol, shared token identity, and overlapping observations. Both carry an explicit historical-validity limitation.

## Historical limitation

The metadata files describe the current registry at retrieval time. They do not prove that a token was listed, had the same mapping, or had active spot and perp trading throughout the Reservoir history. Comparing current numeric `@index` assignments to the 2025 candle slice produced extreme prices for several candidates, so those mappings are marked unresolved rather than treated as basis. This discrepancy is consistent with historical identifier or unit ambiguity; it is not enough evidence to determine the cause. The historical candle data establishes observed overlap only, not identity. Time-valid mapping history and listing metadata are required before widening the default research universe.

Wrapped, bridged, synthetic, and multiplied assets are not normalized by ticker similarity. Only native venue pairs with explicit token identity evidence are included in this initial registry.
