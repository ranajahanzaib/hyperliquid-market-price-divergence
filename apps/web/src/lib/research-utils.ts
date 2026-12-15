export type BasisUnit = "bps" | "%" | "absolute";

export type BasisStats = {
  pair_id: string;
  observations: number;
  mean_basis_bps: number;
  median_basis_bps: number;
  min_basis_bps: number;
  max_basis_bps: number;
  stddev_basis_bps: number;
  mean_absolute_basis_bps: number;
  rms_basis_bps: number;
  premium_percent: number;
  discount_percent: number;
  zero_crossings: number;
  p10_basis_bps: number;
  p25_basis_bps: number;
  p50_basis_bps: number;
  p75_basis_bps: number;
  p90_basis_bps: number;
  p95_basis_bps: number;
  p99_basis_bps: number;
};

export function summarizeRows(
  rows: ReadonlyArray<{ basis_bps: number }>,
  pairId: string,
): BasisStats | null {
  const values = rows.map((row) => row.basis_bps).filter(Number.isFinite);
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const quantile = (fraction: number) =>
    sorted[Math.max(0, Math.ceil(fraction * n) - 1)];
  const mean = sorted.reduce((sum, value) => sum + value, 0) / n;
  const median = n % 2
    ? sorted[Math.floor(n / 2)]
    : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const variance = sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n;
  let premium = 0;
  let discount = 0;
  let zeroCrossings = 0;
  let previousSign = 0;
  for (const value of values) {
    const sign = Math.sign(value);
    if (sign > 0) premium++;
    if (sign < 0) discount++;
    if (sign && previousSign && sign !== previousSign) zeroCrossings++;
    if (sign) previousSign = sign;
  }
  const squareMean = sorted.reduce((sum, value) => sum + value * value, 0) / n;
  return {
    pair_id: pairId,
    observations: n,
    mean_basis_bps: mean,
    median_basis_bps: median,
    min_basis_bps: sorted[0],
    max_basis_bps: sorted[n - 1],
    stddev_basis_bps: Math.sqrt(variance),
    mean_absolute_basis_bps: sorted.reduce((sum, value) => sum + Math.abs(value), 0) / n,
    rms_basis_bps: Math.sqrt(squareMean),
    premium_percent: (premium / n) * 100,
    discount_percent: (discount / n) * 100,
    zero_crossings: zeroCrossings,
    p10_basis_bps: quantile(0.1),
    p25_basis_bps: quantile(0.25),
    p50_basis_bps: median,
    p75_basis_bps: quantile(0.75),
    p90_basis_bps: quantile(0.9),
    p95_basis_bps: quantile(0.95),
    p99_basis_bps: quantile(0.99),
  };
}

export function basisValue(basisBps: number, absoluteBasis: number, unit: BasisUnit) {
  if (unit === "bps") return basisBps;
  return unit === "%" ? basisBps / 100 : absoluteBasis;
}

export function csvCell(value: string | number) {
  const text = String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}
