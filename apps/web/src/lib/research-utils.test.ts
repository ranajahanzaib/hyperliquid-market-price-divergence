import { describe, expect, it } from "vitest";
import { basisValue, csvCell, summarizeRows } from "./research-utils";

describe("basis presentation", () => {
  it("converts signed basis points to percent and preserves absolute basis", () => {
    expect(basisValue(100, 1, "bps")).toBe(100);
    expect(basisValue(100, 1, "%")).toBe(1);
    expect(basisValue(-100, -1, "absolute")).toBe(-1);
  });

  it("summarizes premium, discount, parity, and sign transitions", () => {
    const result = summarizeRows(
      [100, 0, -100, 50].map((basis_bps) => ({ basis_bps })),
      "fixture-pair",
    );

    expect(result).toMatchObject({
      pair_id: "fixture-pair",
      observations: 4,
      mean_basis_bps: 12.5,
      median_basis_bps: 25,
      min_basis_bps: -100,
      max_basis_bps: 100,
      premium_percent: 50,
      discount_percent: 25,
      zero_crossings: 2,
    });
    expect(summarizeRows([{ basis_bps: Number.NaN }], "empty-pair")).toBeNull();
  });

  it("quotes CSV cells and neutralizes formula-leading values", () => {
    expect(csvCell('spot,"perp"')).toBe('"spot,""perp"""');
    expect(csvCell("=IMPORTXML(url)")).toBe('"\'=IMPORTXML(url)"');
    expect(csvCell("PURR")).toBe('"PURR"');
  });
});
