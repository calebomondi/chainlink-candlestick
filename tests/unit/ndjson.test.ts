import { describe, expect, it, vi } from "vitest";
import { NdjsonParser } from "@/lib/ndjson";

const tick = { f: "t", i: "ETHUSD", fid: "0x1", p: 2.68e21, t: 1748525526, s: 1 };

describe("NdjsonParser", () => {
  it("parses newline-delimited objects", () => {
    const p = new NdjsonParser();
    expect(p.push(`${JSON.stringify(tick)}\n{"heartbeat":1}\n`)).toEqual([tick, { heartbeat: 1 }]);
  });

  it("parses back-to-back objects with no separator", () => {
    expect(new NdjsonParser().push('{"a":1}{"b":2}{"c":3}')).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });

  it("reassembles an object split across chunks", () => {
    const p = new NdjsonParser();
    const text = JSON.stringify(tick) + "\n";
    const out: unknown[] = [];
    for (const ch of text) out.push(...p.push(ch)); // worst case: 1 char per chunk
    expect(out).toEqual([tick]);
  });

  it("handles braces and escaped quotes inside strings", () => {
    const obj = { s: 'a } { \\" "', n: { x: 1 } };
    const text = JSON.stringify(obj);
    const p = new NdjsonParser();
    expect([...p.push(text.slice(0, 9)), ...p.push(text.slice(9))]).toEqual([obj]);
  });

  it("skips separators and arrays brackets between objects", () => {
    expect(new NdjsonParser().push('[{"a":1},\r\n {"b":2}]')).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it("reports invalid objects and keeps going", () => {
    const onError = vi.fn();
    const p = new NdjsonParser(onError);
    expect(p.push('{"a":}\n{"b":2}')).toEqual([{ b: 2 }]);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("reset() drops a partial object", () => {
    const p = new NdjsonParser();
    p.push('{"a":');
    p.reset();
    expect(p.push('{"b":1}')).toEqual([{ b: 1 }]);
  });

  it("drops runaway objects", () => {
    const onError = vi.fn();
    const p = new NdjsonParser(onError, 50);
    p.push("{" + '"x":1,'.repeat(20));
    expect(onError).toHaveBeenCalled();
    expect(p.push('{"ok":true}')).toEqual([{ ok: true }]);
  });
});
