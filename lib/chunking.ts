export interface Window {
  /** Inclusive start, unix seconds. */
  from: number;
  /** Inclusive end, unix seconds. */
  to: number;
}

/**
 * Split the inclusive range [from, to] into consecutive, non-overlapping windows
 * where each window satisfies `to - from <= maxWindow`. Windows are returned
 * oldest first and together cover every second in the range exactly once.
 */
export function split(from: number, to: number, maxWindow: number): Window[] {
  if (!Number.isInteger(from) || !Number.isInteger(to)) {
    throw new RangeError("from and to must be integers");
  }
  if (!Number.isInteger(maxWindow) || maxWindow < 1) {
    throw new RangeError("maxWindow must be a positive integer");
  }
  if (from > to) return [];

  const windows: Window[] = [];
  let start = from;
  while (start <= to) {
    const end = Math.min(start + maxWindow, to);
    windows.push({ from: start, to: end });
    start = end + 1;
  }
  return windows;
}
