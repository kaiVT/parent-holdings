import { useEffect, useMemo, useState } from "react";
import type { BaseHolding } from "../data/holdings";
import type { PriceBar, Quote } from "./market";
import {
  hasAnyExtended,
  latestExtendedTimeMs,
  latestPrice,
  marketState,
  type MarketState,
} from "./session";

/** Re-render when the clock crosses a session boundary (checked every 30 s). */
export function useNowTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export interface ExtendedView {
  state: MarketState;
  /** Latest price per held symbol (regular close during regular hours). */
  latest: Record<string, number>;
  closeTotal: number;
  latestTotal: number;
  prevTotal: number;
  /** Show the second (extended) line and use latest prices. */
  showExtended: boolean;
  /** Draw the grey after-hours section on 1D (after the close, at night, weekends/holidays with data). */
  showAfterHoursChart: boolean;
  extTimeMs: number | null;
  extIsPre: boolean;
}

export function useExtendedView(
  positions: BaseHolding[],
  quotes: Record<string, Quote>,
  bars1D: Record<string, PriceBar[]>,
  isFallback: boolean
): ExtendedView {
  const now = useNowTick();
  return useMemo(() => {
    const state = marketState(quotes, Math.max(now, Date.now()));
    const latest: Record<string, number> = {};
    let closeTotal = 0;
    let latestTotal = 0;
    let prevTotal = 0;
    for (const pos of positions) {
      const q = quotes[pos.symbol];
      const close = q?.last ?? pos.averagePrice;
      const p = isFallback ? close : latestPrice(q, pos.averagePrice, state, bars1D[pos.symbol]);
      latest[pos.symbol] = p;
      closeTotal += pos.quantity * close;
      latestTotal += pos.quantity * p;
      prevTotal += pos.quantity * (q?.previousClose ?? close);
    }
    const any = !isFallback && state.useExtended && hasAnyExtended(quotes, state, bars1D);
    return {
      state,
      latest,
      closeTotal,
      latestTotal,
      prevTotal,
      showExtended: any,
      showAfterHoursChart: any && state.phase !== "pre",
      extTimeMs: any ? latestExtendedTimeMs(quotes, state) : null,
      extIsPre: state.phase === "pre",
    };
  }, [positions, quotes, bars1D, isFallback, now]);
}
