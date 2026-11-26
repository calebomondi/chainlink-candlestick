"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { SymbolInfo } from "@/lib/providers/types";

interface Props {
  symbols: SymbolInfo[];
  groups: string[];
  value: string;
  onChange: (symbol: string) => void;
}

function matches(s: SymbolInfo, q: string) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [s.symbol, s.base, s.quote].some((v) => v.toLowerCase().includes(needle));
}

/** Searchable symbol combobox, grouped (PLAN.md §5.5). */
export function SymbolPicker({ symbols, groups, value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const filtered = useMemo(() => {
    const order = new Map(groups.map((g, i) => [g, i]));
    return symbols
      .filter((s) => matches(s, query))
      .sort((a, b) => (order.get(a.group) ?? 99) - (order.get(b.group) ?? 99));
  }, [symbols, groups, query]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const openPicker = () => {
    setQuery("");
    setActive(Math.max(0, symbols.findIndex((s) => s.symbol === value)));
    setOpen(true);
  };

  const choose = (s: SymbolInfo | undefined) => {
    if (!s) return;
    onChange(s.symbol);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(filtered[active]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  const current = symbols.find((s) => s.symbol === value);

  return (
    <div className="symbol-picker" ref={rootRef}>
      <button type="button" className="symbol-button" aria-haspopup="listbox" aria-expanded={open} onClick={() => (open ? setOpen(false) : openPicker())}>
        <span className="symbol-name">{value}</span>
        {current && <span className="symbol-group">{current.group}</span>}
        <span aria-hidden>▾</span>
      </button>
      {open && (
        <div className="symbol-popover">
          <input
            ref={inputRef}
            type="text"
            placeholder="Search symbols"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={filtered[active] ? `${listId}-${filtered[active].symbol}` : undefined}
          />
          <ul id={listId} role="listbox" aria-label="Symbols">
            {filtered.length === 0 && <li className="symbol-empty">No matches</li>}
            {filtered.map((s, i) => (
              <li key={s.symbol} role="presentation">
                {(i === 0 || filtered[i - 1].group !== s.group) && <div className="symbol-heading">{s.group}</div>}
                <div
                  id={`${listId}-${s.symbol}`}
                  role="option"
                  aria-selected={s.symbol === value}
                  className={i === active ? "symbol-option active" : "symbol-option"}
                  onPointerEnter={() => setActive(i)}
                  onClick={() => choose(s)}
                >
                  <span>{s.symbol}</span>
                  <span className="symbol-pair">
                    {s.base}/{s.quote}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
