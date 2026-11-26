import { describe, expect, it } from "vitest";
import { formatChange, formatPrice, priceFormatFor } from "@/lib/format";

describe("format", () => {
  it("picks precision by magnitude", () => {
    expect(priceFormatFor(95000)).toEqual({ precision: 2, minMove: 0.01 });
    expect(priceFormatFor(237.9181)).toEqual({ precision: 3, minMove: 0.001 });
    expect(priceFormatFor(1.08)).toEqual({ precision: 4, minMove: 0.0001 });
    expect(priceFormatFor(0.5)).toEqual({ precision: 6, minMove: 0.000001 });
    expect(priceFormatFor(0.00012)).toEqual({ precision: 8, minMove: 0.00000001 });
  });

  it("formats prices", () => {
    expect(formatPrice(95123.456)).toBe("95,123.46");
    expect(formatPrice(1.08)).toBe("1.0800");
    expect(formatPrice(NaN)).toBe("—");
  });

  it("formats change", () => {
    expect(formatChange(100, 101.234)).toBe("+1.23%");
    expect(formatChange(100, 99)).toBe("−1.00%");
    expect(formatChange(0, 1)).toBe("—");
  });
});
