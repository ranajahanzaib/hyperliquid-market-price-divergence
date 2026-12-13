# Temporal alignment

The `candles_1m.minute` source column is the start of the UTC minute. Its close is treated as available at `minute + 1 minute`; chart timestamps and derived observations use that end time. Spot and perpetual candles are paired only when both have a valid close in that same interval.

The candle pipeline does not use nearest-neighbor matching, future observations, zero-price substitution, or forward fill. A missing row means no comparison for that instrument and interval; Reservoir candles are present only for minutes with trades. Same-minute closes can still reflect executions at different instants, so synchronized candle basis is historical comparison rather than simultaneous executable basis.

The `price-alignment` crate also exposes `align_backward_asof` for timestamped spot and perpetual observations. It selects the newest valid observation at or before the evaluation time on each leg. Future rows are ignored, each selected price is rejected when its age exceeds the configured maximum, and no value is carried beyond that bound. The result includes each leg's selected timestamp, age in seconds, and status, along with the signed inter-leg timestamp difference (perpetual timestamp minus spot timestamp; positive means the perpetual is newer).

Use `parse_max_staleness` for the standard `15s`, `30s`, `1m`, and `5m` limits or a custom integer seconds/minutes/hours duration. Custom limits must be between 1 second and 24 hours. This ceiling is finite and prevents accidental unbounded carry-forward.

Each leg carries explicit listing, partition, activity, and data-quality context. The result classifies it as `observed`, `inactive`, `missing_partition`, `outside_listing_period`, `stale`, or `unresolved_quality_issue`. Explicit out-of-listing, missing-partition, and quality states take precedence over candidate observations. A missing observation with no known cause is `unresolved_quality_issue`, never an invented inactive interval or zero price. Per-leg classifications are retained; if the pair cannot be aligned, the aggregate status uses the precedence `outside_listing_period`, `missing_partition`, `unresolved_quality_issue`, `stale`, then `inactive`.

The current starter dashboard continues to use synchronized completed-minute candle closes. Callers should use the as-of result only when they can supply reliable partition, listing, activity, and quality metadata for both legs; unknown causes remain visible as unresolved.
