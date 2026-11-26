import { describe, expect, it } from "vitest";
import { split } from "@/lib/chunking";

function assertCovers(from: number, to: number, max: number) {
  const ws = split(from, to, max);
  expect(ws[0].from).toBe(from);
  expect(ws.at(-1)!.to).toBe(to);
  ws.forEach((w, i) => {
    expect(w.to - w.from).toBeLessThanOrEqual(max);
    expect(w.to).toBeGreaterThanOrEqual(w.from);
    if (i > 0) expect(w.from).toBe(ws[i - 1].to + 1); // no gaps, no overlap
  });
  return ws;
}

describe("split", () => {
  it("returns a single window when the range fits", () => {
    expect(split(100, 200, 1000)).toEqual([{ from: 100, to: 200 }]);
  });

  it("handles a range of exactly maxWindow as one window", () => {
    expect(split(0, 1000, 1000)).toEqual([{ from: 0, to: 1000 }]);
  });

  it("splits one second past the limit into two windows", () => {
    expect(split(0, 1001, 1000)).toEqual([
      { from: 0, to: 1000 },
      { from: 1001, to: 1001 },
    ]);
  });

  it("covers large ranges without gaps or oversize windows", () => {
    const ws = assertCovers(1_700_000_000, 1_700_000_000 + 30 * 86400, 423_360);
    expect(ws.length).toBe(Math.ceil((30 * 86400 + 1) / 423_361));
  });

  it("handles from === to", () => {
    expect(split(5, 5, 10)).toEqual([{ from: 5, to: 5 }]);
  });

  it("returns nothing for an inverted range", () => {
    expect(split(10, 5, 10)).toEqual([]);
  });

  it("rejects bad arguments", () => {
    expect(() => split(0.5, 10, 10)).toThrow(RangeError);
    expect(() => split(0, 10, 0)).toThrow(RangeError);
  });
});
