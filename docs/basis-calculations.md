# Basis calculations

For eligible spot close `S` and perpetual close `P` from the same completed UTC minute:

- Absolute basis: `P - S`.
- Percentage basis: `(P / S - 1) * 100`.
- Basis points: `(P / S - 1) * 10000`.
- Log basis: `ln(P / S)`.

Positive basis means the perpetual close is above spot; negative basis means it is below spot. Prices must be positive and finite. The candle close is timestamped at the interval end, and missing intervals remain absent. These are executed candle prices; fees, funding, slippage, execution risk, and transfer costs are not modeled.

Fill VWAP is `sum(price * base_size) / sum(base_size)` per market and completed minute. Same-minute spot/perpetual VWAP basis is emitted only when each leg has at least three counted ordinary executions. Quote notional remains denominated in USDC and is not labeled USD.

The current starter output includes absolute and basis-point values. The Go API also reports descriptive statistics for a pair (mean, median, extrema, population standard deviation, mean absolute basis, RMS divergence, premium/discount share, zero crossings, and empirical quantiles) at `/api/v1/pairs/{id}/statistics`.

The `/api/v1/events` endpoint detects historical episodes using an absolute basis threshold (default 50 bps) and minimum duration (default 10 minutes). It merges qualifying observations across at most one missing minute, measures duration through the final one-minute candle interval, and marks episodes that reach the pair's last available observation as right-censored. These are configurable research filters, not universal market thresholds or trading signals. Rolling and prior-only statistical detectors and alert replay are outside the current feature set.
