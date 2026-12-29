import { etWallClockToEpoch, getEtParts } from "./chartMath";
import { parseNum } from "./market";
import type { LimitOrder } from "./storage";

/**
 * Simulated limit-buy fills.
 *
 * Rule: an order fills when the stock's regular-session (9:30–16:00 ET) low at any time after the
 * order was placed is at or below the target price, or when a live regular-session trade after
 * placement is at or below it. Fill price is the target price.
 *
 * History comes from the same free CNBC chart feed the charts use, which carries a low per bar:
 * 1D = 1-minute bars for the last ~2 sessions, 5D = 5-minute bars for the last ~6 sessions,
 * 1Y = daily bars. On the placement day only bars that start at or after placement count; when only
 * daily bars reach back to the placement day, that day's low counts only if the order was placed
 * before that session opened. Missing data never fills.
 */

export interface LowBar {
  /** Bar start, epoch ms. */
  t: number;
  low: number;
}

export interface LowHistory {
  intraday: LowBar[];
  intradayStepMs: number;
  daily: LowBar[];
}

export interface LiveQuoteLite {
  last: number;
  lastTimeMs: number;
  dayLow?: number;
}

const OPEN_MIN = 9 * 60 + 30;
const CLOSE_MIN = 16 * 60;
const MIN = 60_000;

function regular(t: number): boolean {
  const m = getEtParts(t).minutesOfDay;
  return m >= OPEN_MIN && m <= CLOSE_MIN;
}

function sessionOpen(t: number): number {
  const p = getEtParts(t);
  return etWallClockToEpoch(p.year, p.month, p.day, 9, 30);
}

function sessionClose(t: number): number {
  const p = getEtParts(t);
  return etWallClockToEpoch(p.year, p.month, p.day, 16, 0);
}

function etDateKeyDaysBefore(t: number, days: number): string {
  // Midday UTC of the ET date, shifted by whole days, is safely inside the target ET date.
  const key = getEtParts(t).dateKey;
  const noon = Date.parse(key + "T12:00:00Z") - days * 86400_000;
  return new Date(noon).toISOString().slice(0, 10);
}

function isWeekdayKey(key: string): boolean {
  const d = new Date(key + "T12:00:00Z").getUTCDay();
  return d !== 0 && d !== 6;
}

/**
 * True when intraday bars reach back to placement: placement is on or after the first bar, on the
 * same day, or after the previous session's close with no session in between (overnight, weekend,
 * or a one-day market holiday).
 */
function intradayCovers(firstBarT: number, placed: number, daily: LowBar[]): boolean {
  if (placed >= firstBarT) return true;
  const firstKey = getEtParts(firstBarT).dateKey;
  const placedKey = getEtParts(placed).dateKey;
  if (placedKey === firstKey) return true;
  if (placed < sessionClose(placed)) return false;
  const sessions = new Set(daily.map((d) => getEtParts(d.t).dateKey));
  for (let k = etDateKeyDaysBefore(firstBarT, 1); k > placedKey; k = etDateKeyDaysBefore(Date.parse(k + "T12:00:00Z"), 1)) {
    if (sessions.size ? sessions.has(k) : isWeekdayKey(k)) return false;
  }
  return true;
}

/** Lowest regular-session price seen since placement, or null when nothing reliable is known. */
export function lowestSince(order: LimitOrder, history: LowHistory | null, quote: LiveQuoteLite | null): number | null {
  const placed = order.placedAt;
  const lows: number[] = [];

  if (history) {
    const intra = history.intraday.filter((b) => regular(b.t)).sort((a, b) => a.t - b.t);
    const first = intra[0];
    if (first && intradayCovers(first.t, placed, history.daily)) {
      // Only bars that start at or after placement: an earlier bar may hold a low from before it.
      for (const b of intra) if (b.t >= placed) lows.push(b.low);
    } else if (history.daily.length > 0) {
      const placedKey = getEtParts(placed).dateKey;
      for (const d of history.daily) {
        const key = getEtParts(d.t).dateKey;
        if (key > placedKey) lows.push(d.low);
        else if (key === placedKey && placed <= sessionOpen(d.t)) lows.push(d.low);
      }
      const dailyKeys = new Set(history.daily.map((d) => getEtParts(d.t).dateKey));
      for (const b of intra) {
        if (!dailyKeys.has(getEtParts(b.t).dateKey) && b.t >= placed) lows.push(b.low);
      }
    }
  }

  if (quote) {
    if (quote.last > 0 && Number.isFinite(quote.lastTimeMs) && quote.lastTimeMs >= placed && regular(quote.lastTimeMs)) {
      lows.push(quote.last);
    }
    // Today's low covers the whole session, so it only counts when the order predates today's open.
    if (
      quote.dayLow &&
      quote.dayLow > 0 &&
      Number.isFinite(quote.lastTimeMs) &&
      placed <= sessionOpen(quote.lastTimeMs)
    ) {
      lows.push(quote.dayLow);
    }
  }

  const valid = lows.filter((v) => Number.isFinite(v) && v > 0);
  return valid.length ? Math.min(...valid) : null;
}

export function shouldFill(order: LimitOrder, history: LowHistory | null, quote: LiveQuoteLite | null): boolean {
  const low = lowestSince(order, history, quote);
  return low !== null && low <= order.targetPrice + 1e-9;
}

export function historyCoversPlacement(history: LowHistory, placedAt: number): boolean {
  const intra = history.intraday.filter((b) => regular(b.t)).sort((a, b) => a.t - b.t);
  return intra.length > 0 && intradayCovers(intra[0].t, placedAt, history.daily);
}

async function fetchChart(symbol: string, key: "1D" | "5D" | "1Y"): Promise<LowBar[] | null> {
  const url = `https://ts-api.cnbc.com/harmony/app/charts/${key}.json?symbol=${encodeURIComponent(symbol)}&_=${Date.now()}`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const json = await res.json();
    const raw: Array<Record<string, unknown>> = json?.barData?.priceBars || [];
    const out: LowBar[] = [];
    for (const b of raw) {
      const t = Number(b.tradeTimeinMills);
      const low = parseNum(b.low);
      const close = parseNum(b.close);
      const v = Number.isFinite(low) && low > 0 ? low : close;
      if (Number.isFinite(t) && t > 0 && Number.isFinite(v) && v > 0) out.push({ t, low: v });
    }
    return out.length ? out : null;
  } catch {
    return null;
  }
}

function inferStep(bars: LowBar[], fallback: number): number {
  const gaps: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const g = bars[i].t - bars[i - 1].t;
    if (g > 0 && g <= 30 * MIN) gaps.push(g);
  }
  if (!gaps.length) return fallback;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/** Loads low history for one symbol. Returns null when no live history could be loaded. */
export async function fetchLowHistory(symbol: string, placedAt: number): Promise<LowHistory | null> {
  const oneDay = await fetchChart(symbol, "1D");
  const intra1 = (oneDay || []).filter((b) => regular(b.t)).sort((a, b) => a.t - b.t);
  const covers = (bars: LowBar[]) => bars.length > 0 && intradayCovers(bars[0].t, placedAt, []);
  if (covers(intra1)) {
    return { intraday: intra1, intradayStepMs: inferStep(intra1, MIN), daily: [] };
  }
  const fiveDay = await fetchChart(symbol, "5D");
  const intra5 = (fiveDay || []).filter((b) => regular(b.t)).sort((a, b) => a.t - b.t);
  if (covers(intra5)) {
    return { intraday: intra5, intradayStepMs: inferStep(intra5, 5 * MIN), daily: [] };
  }
  const year = await fetchChart(symbol, "1Y");
  const best = intra5.length ? intra5 : intra1;
  if (!year && !best.length) return null;
  return {
    intraday: best,
    intradayStepMs: inferStep(best, 5 * MIN),
    daily: (year || []).sort((a, b) => a.t - b.t),
  };
}

export interface LiveQuoteFull extends LiveQuoteLite {
  symbol: string;
}

/** Live quotes for symbols outside the holdings (unheld tickers with pending orders). Null on failure. */
export async function fetchLiveQuotes(symbols: string[]): Promise<Record<string, LiveQuoteFull> | null> {
  if (!symbols.length) return {};
  const url =
    `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(
      symbols.join("|")
    )}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const json = await res.json();
    const rawList = json?.FormattedQuoteResult?.FormattedQuote;
    const arr: Array<Record<string, unknown>> = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
    const out: Record<string, LiveQuoteFull> = {};
    for (const q of arr) {
      const sym = String(q.symbol || "").toUpperCase();
      const last = parseNum(q.last);
      if (!sym || !(last > 0)) continue;
      out[sym] = {
        symbol: sym,
        last,
        lastTimeMs: Date.parse(String(q.last_time || "")),
        dayLow: parseNum(q.low),
      };
    }
    return out;
  } catch {
    return null;
  }
}

export function parseQuoteTime(lastTime: string): number {
  return Date.parse(lastTime || "");
}
