# Temporal alignment

The `candles_1m.minute` source column is the start of the UTC minute. Its close is treated as available at `minute + 1 minute`; chart timestamps and derived observations use that end time. Spot and perpetual candles are paired only when both have a valid close in that same interval.

The implementation does not use nearest-neighbor matching, future observations, zero-price substitution, or forward fill. A missing row means no comparison for that instrument and interval; Reservoir candles are present only for minutes with trades. Same-minute closes can still reflect executions at different instants, so synchronized candle basis is historical comparison rather than simultaneous executable basis.
