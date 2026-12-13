# Historical divergence event detectors

`GET /api/v1/events` defaults to `absolute_basis_threshold`, preserving the original endpoint behavior. Every statistical baseline uses observations with timestamps strictly earlier than the observation being evaluated. The current observation is compared with that baseline but never contributes to it. `lookback` and `min_history` count prior observed rows for the same pair, not elapsed time.

| `detector` | Measured value and default threshold | Threshold unit |
| --- | --- | --- |
| `absolute_basis_threshold` | Absolute basis, default 50 | bps; legacy `threshold_bps` is accepted |
| `rolling_z_score` | Absolute z-score of signed basis against prior-window mean and population standard deviation, default 3 | z-score |
| `historical_percentile` | Prior empirical rank of absolute basis, default 0.99 | percentile in `(0.5, 1)` |
| `robust_mad` | Absolute robust z-score of signed basis using prior median and `1.4826 × MAD`, default 3 | robust z-score |
| `rapid_expansion` | Increase in absolute basis from the previous observation, per elapsed minute, default 5 | bps/minute |
| `rapid_contraction` | Decrease in absolute basis from the previous observation, per elapsed minute, default 5 | bps/minute |
| `unusual_volume_divergence` | Robust z-score of `abs(log(perpetual candle volume) - log(spot candle volume))` versus prior values, default 3 | robust z-score |

The default lookback is 120 observed rows and the default minimum history is 30. Both can be configured: `lookback` is 10–10000, and `min_history` is 10 through the selected lookback. Z-score, percentile, MAD, and volume detectors do not flag a row until the minimum prior history exists. Rapid expansion and contraction compare the current row with the latest strictly earlier row and normalize by elapsed minutes; they do not use a rolling baseline. A zero-variance z-score baseline or zero MAD has no score and does not trigger. The volume detector uses candle volumes and skips rows unless both are finite and positive; it does not use the optional crossed-fill aggregates.

Consecutive qualifying observations form one event, allowing at most one missing minute between them. The minimum duration includes the final one-minute candle interval. Event `severity` is the maximum qualifying detector score in the episode; `threshold_unit` identifies its units, and `detector_threshold` records the configured threshold. `peak_at` continues to identify the largest absolute basis observation in the episode. `recovery_time_minutes` is populated when a following non-qualifying observation is observed within the permitted gap. It is `null` when recovery is not observed. An event ending at that pair's final available observation is right-censored and is never assigned a recovery time.

Detectors are retrospective research filters. The starter dataset covers a bounded historical interval, and these episodes do not imply causality, executability, or a trading signal.
