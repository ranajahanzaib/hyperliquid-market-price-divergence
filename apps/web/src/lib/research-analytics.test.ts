import { describe, expect, it } from "vitest";
import { autocorrelation, contiguousPairs, empiricalCdf, estimateMeanReversion, kaplanMeier, sampleQuantile } from "./research-analytics";

describe("research analytics", () => {
  it("builds empirical distributions from observed values", () => {
    expect(empiricalCdf([3, 1, 2])).toEqual([[1, 1 / 3], [2, 2 / 3], [3, 1]]);
    expect(sampleQuantile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(sampleQuantile([], 0.5)).toBeNull();
  });

  it("requires contiguous one-minute observations for lag and regression pairs", () => {
    const rows = [0, 1, 3].map((minute) => ({ minute: `2025-11-18T00:0${minute}:00Z`, basis_bps: minute * 10, spot: 100, perp: 100 }));
    expect(contiguousPairs(rows, (row) => row.basis_bps)).toHaveLength(1);
    expect(estimateMeanReversion(rows).observations).toBe(1);
  });

  it("returns descriptive autocorrelation and leaves constant series unsupported", () => {
    expect(autocorrelation([1, 2, 3, 4], 2)).toHaveLength(2);
    expect(autocorrelation([1, 1, 1])).toEqual([]);
  });

  it("accounts for right-censored episodes in survival estimates", () => {
    const curve = kaplanMeier([
      { minutes: 1, censored: false },
      { minutes: 2, censored: false },
      { minutes: 2, censored: true },
    ]);
    expect(curve).toHaveLength(2);
    expect(curve[0]).toMatchObject({ minutes: 1, atRisk: 3, events: 1, censored: 0 });
    expect(curve[0].survival).toBeCloseTo(2 / 3);
    expect(curve[1]).toMatchObject({ minutes: 2, atRisk: 2, events: 1, censored: 1 });
    expect(curve[1].survival).toBeCloseTo(1 / 3);
  });
});
