/**
 * Incremental parser for the upstream chunked stream (PLAN.md §4.3).
 *
 * Rather than splitting on newlines, it scans for complete top-level JSON objects
 * by tracking brace depth (string- and escape-aware). That one approach handles
 * newline-delimited JSON, back-to-back objects (`}{`), objects split across
 * chunks, and stray separators between objects — framing is an open question
 * (PLAN.md §9.1), so we don't depend on it.
 *
 * Feed it decoded text (use `TextDecoder` with `{ stream: true }`).
 */
export class NdjsonParser {
  private buf = "";
  /** Index in `buf` where the scan resumes. */
  private pos = 0;
  /** Index of the `{` opening the current object, or -1 when between objects. */
  private start = -1;
  private depth = 0;
  private inString = false;
  private escaped = false;

  constructor(
    private readonly onError?: (err: unknown, text: string) => void,
    /** Drop the buffer if a single object grows past this many characters. */
    private readonly maxObjectLength = 1_000_000,
  ) {}

  /** Add a chunk of text; returns every object it completed. */
  push(chunk: string): unknown[] {
    this.buf += chunk;
    const out: unknown[] = [];

    for (; this.pos < this.buf.length; this.pos++) {
      const ch = this.buf[this.pos];

      if (this.start === -1) {
        // Between objects: skip whitespace, newlines, commas, `[`, etc.
        if (ch === "{") {
          this.start = this.pos;
          this.depth = 1;
          this.inString = false;
          this.escaped = false;
        }
        continue;
      }

      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (ch === "\\") this.escaped = true;
        else if (ch === '"') this.inString = false;
        continue;
      }

      if (ch === '"') this.inString = true;
      else if (ch === "{") this.depth++;
      else if (ch === "}" && --this.depth === 0) {
        const text = this.buf.slice(this.start, this.pos + 1);
        try {
          out.push(JSON.parse(text));
        } catch (err) {
          this.onError?.(err, text);
        }
        this.start = -1;
      }
    }

    this.compact();
    return out;
  }

  /** Discard any partial object (e.g. on reconnect). */
  reset(): void {
    this.buf = "";
    this.pos = 0;
    this.start = -1;
    this.depth = 0;
    this.inString = false;
    this.escaped = false;
  }

  /** Drop consumed text so the buffer only holds the partial object, if any. */
  private compact(): void {
    if (this.start === -1) {
      this.buf = "";
      this.pos = 0;
      return;
    }
    if (this.pos - this.start > this.maxObjectLength) {
      this.onError?.(new Error("object too large"), this.buf.slice(this.start, this.start + 200));
      this.reset();
      return;
    }
    this.buf = this.buf.slice(this.start);
    this.pos -= this.start;
    this.start = 0;
  }
}
