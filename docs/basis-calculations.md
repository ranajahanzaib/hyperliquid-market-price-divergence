# Basis calculations

For eligible spot close `S` and perpetual close `P` from the same completed UTC minute:

- Absolute basis: `P - S`.
- Percentage basis: `(P / S - 1) * 100`.
- Basis points: `(P / S - 1) * 10000`.
- Log basis: `ln(P / S)`.

Positive basis means the perpetual close is above spot; negative basis means it is below spot. Prices must be positive and finite. The candle close is timestamped at the interval end, and missing intervals remain absent. These are executed candle prices; fees, funding, slippage, execution risk, and transfer costs are not modeled.

Fill VWAP is `sum(price * base_size) / sum(base_size)` per market and completed minute. Same-minute spot/perpetual VWAP basis is emitted only when each leg has at least three counted ordinary executions. Quote notional remains denominated in USDC and is not labeled USD.

The generated basis snapshot includes an `analytics` entry for each basis observation and an `analytics_config` object recording the near-zero tolerance and minimum coverage fraction. Each entry adds `log_basis` plus the 15-minute, 1-hour, 4-hour, 24-hour, 7-day, and 30-day rolling windows. A window uses prior completed observations with timestamps in `[t - window, t)`; the observation at time `t` is not included in its own baseline. The default minimum coverage is 80% of expected one-minute intervals, and the required observation count is the ceiling of that fraction of the window length. Unavailable windows report their count and coverage while leaving statistical values null.

Available windows report mean, median, population standard deviation, 10th/90th percentile bands, prior-only z-score, median absolute deviation, spot/perpetual one-minute return correlation, and one-minute basis change. Correlation uses adjacent one-minute return pairs only. A zero standard deviation has no z-score. The default near-parity tolerance is 5 bps and is configurable in `AnalyticsConfig`.

Each observation also records its phase (`premium`, `discount`, or `near_parity`), transitions (expansion/contraction, sign reversal, or near-parity entry/exit), signed absolute-basis velocity in bps/minute, current episode duration, longest continuous premium/discount durations to date, and time to normalization when an observed continuous episode returns to near parity. A time gap breaks continuity, so missing intervals are not forward-filled into episodes. At an unfinished series boundary, time to normalization remains null.

The Go API reports descriptive statistics for a pair (mean, median, extrema, population standard deviation, mean absolute basis, RMS divergence, premium/discount share, zero crossings, and empirical quantiles) at `/api/v1/pairs/{id}/statistics`. The rolling analytics are stored alongside the basis observations in the generated `data/processed/basis.json` snapshot.

The `/api/v1/events` endpoint detects historical episodes using configurable prior-only detectors. See [event detection](../apps/api/docs/event-detection.md) for formulas, warm-up requirements, and censoring behavior. These are research filters, not universal market thresholds or trading signals.
