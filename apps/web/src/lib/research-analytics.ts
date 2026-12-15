export type TimedBasis = {
  minute: string;
  basis_bps: number;
  spot: number;
  perp: number;
};

export type DurationObservation = { minutes: number; censored: boolean };

export function empiricalCdf(values: number[]) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.map((value, index) => [value, (index + 1) / sorted.length] as const);
}

export function sampleQuantile(values: number[], probability: number) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(probability * sorted.length) - 1));
  return sorted[index];
}

export function autocorrelation(values: number[], maxLag = 30) {
  const finite = values.filter(Number.isFinite);
  const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length;
  const denominator = finite.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  if (finite.length < 3 || denominator === 0) return [];
  return Array.from({ length: Math.min(maxLag, finite.length - 1) }, (_, index) => {
    const lag = index + 1;
    const numerator = finite.slice(lag).reduce((sum, value, i) => sum + (value - mean) * (finite[i] - mean), 0);
    return [lag, numerator / denominator] as const;
  });
}

export function estimateMeanReversion(rows: TimedBasis[]) {
  const ordered = [...rows].sort((a, b) => Date.parse(a.minute) - Date.parse(b.minute));
  const pairs = ordered.slice(1).flatMap((row, index) => {
    const previous = ordered[index];
    if (Date.parse(row.minute) - Date.parse(previous.minute) !== 60_000) return [];
    return [{ x: previous.basis_bps, y: row.basis_bps - previous.basis_bps }];
  });
  if (pairs.length < 10) return { observations: pairs.length, slope: null, standardError: null, halfLifeMinutes: null };
  const meanX = pairs.reduce((sum, point) => sum + point.x, 0) / pairs.length;
  const meanY = pairs.reduce((sum, point) => sum + point.y, 0) / pairs.length;
  const sxx = pairs.reduce((sum, point) => sum + (point.x - meanX) ** 2, 0);
  if (sxx === 0) return { observations: pairs.length, slope: null, standardError: null, halfLifeMinutes: null };
  const slope = pairs.reduce((sum, point) => sum + (point.x - meanX) * (point.y - meanY), 0) / sxx;
  const intercept = meanY - slope * meanX;
  const residual = pairs.reduce((sum, point) => sum + (point.y - intercept - slope * point.x) ** 2, 0);
  const standardError = Math.sqrt((residual / (pairs.length - 2)) / sxx);
  const phi = 1 + slope;
  const halfLifeMinutes = slope < 0 && phi > 0 && phi < 1 ? -Math.LN2 / Math.log(phi) : null;
  return { observations: pairs.length, slope, standardError, halfLifeMinutes };
}

export function kaplanMeier(observations: DurationObservation[]) {
  const times = [...new Set(observations.map((item) => item.minutes).filter((value) => Number.isFinite(value) && value >= 0))].sort((a, b) => a - b);
  let atRisk = observations.length;
  let survival = 1;
  return times.map((minutes) => {
    const events = observations.filter((item) => item.minutes === minutes && !item.censored).length;
    const censored = observations.filter((item) => item.minutes === minutes && item.censored).length;
    if (atRisk && events) survival *= 1 - events / atRisk;
    const point = { minutes, survival, atRisk, events, censored };
    atRisk -= events + censored;
    return point;
  });
}

export function contiguousPairs<T extends { minute: string }>(rows: T[], value: (row: T) => number) {
  const ordered = [...rows].sort((a, b) => Date.parse(a.minute) - Date.parse(b.minute));
  return ordered.slice(1).flatMap((row, index) => {
    const previous = ordered[index];
    if (Date.parse(row.minute) - Date.parse(previous.minute) !== 60_000) return [];
    return [{ previous: value(previous), current: value(row), minute: row.minute }];
  });
}
