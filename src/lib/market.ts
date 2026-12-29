import { ALL_SYMBOLS } from "../data/holdings";
import type { RangeKey } from "../data/i18n";
import { dailyBarsReach, etWallClockToEpoch, getEtParts, weekAnchorDate, type WeekSession } from "./chartMath";

export interface Quote {
  symbol: string;
  last: number;
  previousClose: number;
  change: number;
  changePct: number;
  lastTime: string;
  lastTimeDate: string;
  marketStatus: string;
  /** Extended-hours (pre/post) price from ExtendedMktQuote; kept apart from the regular `last`. */
  extPrice?: number;
  /** Epoch ms of the extended price. */
  extTimeMs?: number;
  extKind?: "pre" | "post";
  /** Regular-session day low, when the live feed provides it. */
  dayLow?: number;
  dayOpen?: number;
  /** The feed had no last trade, so last is only the previous close (display only). */
  noLastTrade?: boolean;
}

export function stripExtended(quotes: Record<string, Quote>): Record<string, Quote> {
  const out: Record<string, Quote> = {};
  for (const [sym, q] of Object.entries(quotes)) {
    const { extPrice: _p, extTimeMs: _t, extKind: _k, ...rest } = q;
    void _p; void _t; void _k;
    out[sym] = rest;
  }
  return out;
}

/**
 * Extended quote time. Pre/post trades carry a full ISO last_time; a carried-over after-hours price
 * (POST_MKT_PREV, e.g. HROW before its first pre-market trade) has a bare date and the clock in
 * last_timedate ("7:46 PM EST").
 */
export function parseExtendedTime(lastTime: string, lastTimeDate: string): number {
  const raw = (lastTime || "").trim();
  if (/\dT\d/.test(raw)) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : NaN;
  }
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const c = /(\d{1,2}):(\d{2})\s*([AP])\.?M/i.exec(lastTimeDate || "");
  if (!d || !c) return NaN;
  let h = Number(c[1]) % 12;
  if (c[3].toUpperCase() === "P") h += 12;
  return etWallClockToEpoch(Number(d[1]), Number(d[2]), Number(d[3]), h, Number(c[2]));
}

export interface PriceBar {
  t: number; // UTC epoch ms
  close: number;
}

export type CnbcChartKey = "1D" | "5D" | "1Y" | "5Y";

export function rangeToCnbcKey(range: RangeKey): CnbcChartKey {
  if (range === "1D") return "1D";
  if (range === "1W") return "5D";
  if (range === "5Y") return "5Y";
  // 1M, 3M, YTD, 1Y all slice accurately from CNBC 1Y (~2 years of daily bars)
  return "1Y";
}

export function parseNum(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const cleaned = v.replace(/[$,%+\s,]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  staggerMs: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let idx = 0;
  async function worker(workerIndex: number) {
    if (staggerMs > 0 && workerIndex > 0) {
      await sleep(workerIndex * staggerMs);
    }
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i]);
      if (staggerMs > 0) await sleep(staggerMs);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, (_, w) => worker(w))
  );
  return out;
}

const chartCache = new Map<string, PriceBar[]>();
const inFlightCache = new Map<string, Promise<{ bars: PriceBar[]; isFallback: boolean }>>();
let fallbackHistoryPromise: Promise<Record<string, Record<string, [number, number][]>> | null> | null = null;
let fallbackRangesCache: Record<string, Record<string, [number, number][]>> | null = null;

async function loadFallbackHistory() {
  if (!fallbackHistoryPromise) {
    fallbackHistoryPromise = fetch(`${import.meta.env.BASE_URL}fallback-history.json`, { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
      const ranges = j && j.ranges ? j.ranges : null;
      if (ranges) fallbackRangesCache = ranges;
      return ranges;
    })
      .catch(() => null);
  }
  return fallbackHistoryPromise;
}

/**
 * After-hours / overnight, CNBC rolls previous_day_closing onto today's close (prev === last)
 * while keeping the session's real change. Derive the session baseline from that change.
 */
function sessionBaseline(last: number, prev: number, change: number, changePct: number): number {
  const base = Number.isFinite(prev) && prev > 0 ? prev : last;
  if (Math.abs(base - last) >= 1e-6) return base;
  if (Number.isFinite(change) && Math.abs(change) > 1e-6) {
    const derived = last - change;
    return derived > 0 ? derived : base;
  }
  if (Number.isFinite(changePct) && Math.abs(changePct) > 1e-6 && changePct > -99.9) {
    return last / (1 + changePct / 100);
  }
  return base;
}

export async function fetchQuotes(
  symbols: string[] = ALL_SYMBOLS
): Promise<{ quotes: Record<string, Quote>; isFallback: boolean; fetchedAt: number }> {
  const url =
    `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(
      symbols.join("|")
    )}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`;

  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const rawList = json?.FormattedQuoteResult?.FormattedQuote;
    const arr = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
    const quotes: Record<string, Quote> = {};
    for (const q of arr) {
      const sym = String(q.symbol || "").toUpperCase();
      if (!sym) continue;
      const last = parseNum(q.last);
      const rawPrev = parseNum(q.previous_day_closing);
      const rawChg = parseNum(q.change);
      const rawPct = parseNum(q.change_pct);
      const safeLast = Number.isFinite(last) && last > 0 ? last : rawPrev;
      if (!Number.isFinite(safeLast) || safeLast <= 0) continue;

      const effectivePrev = sessionBaseline(safeLast, rawPrev, rawChg, rawPct);

      const effectiveChange = Number.isFinite(rawChg) ? rawChg : safeLast - effectivePrev;
      const effectivePct = Number.isFinite(rawPct)
        ? rawPct
        : effectivePrev > 0
        ? (effectiveChange / effectivePrev) * 100
        : 0;

      quotes[sym] = {
        symbol: sym,
        last: safeLast,
        previousClose: effectivePrev,
        change: effectiveChange,
        changePct: effectivePct,
        lastTime: String(q.last_time || ""),
        lastTimeDate: String(q.last_timedate || ""),
        marketStatus: String(q.curmktstatus || ""),
      };
      const dayLow = parseNum(q.low);
      if (Number.isFinite(dayLow) && dayLow > 0) quotes[sym].dayLow = dayLow;
      const dayOpen = parseNum(q.open);
      if (Number.isFinite(dayOpen) && dayOpen > 0) quotes[sym].dayOpen = dayOpen;
      if (!(Number.isFinite(last) && last > 0)) quotes[sym].noLastTrade = true;
      const ext = q.ExtendedMktQuote;
      if (ext && typeof ext === "object") {
        const extPrice = parseNum(ext.last);
        const extTimeMs = parseExtendedTime(String(ext.last_time || ""), String(ext.last_timedate || ""));
        if (Number.isFinite(extPrice) && extPrice > 0) {
          quotes[sym].extPrice = extPrice;
          quotes[sym].extTimeMs = extTimeMs;
          quotes[sym].extKind = String(ext.type || "").toUpperCase().includes("PRE") ? "pre" : "post";
        }
      }
    }
    if (Object.keys(quotes).length >= Math.min(symbols.length, 10)) {
      return { quotes, isFallback: false, fetchedAt: Date.now() };
    }
    throw new Error("Incomplete quote response");
  } catch {
    const res = await fetch(`${import.meta.env.BASE_URL}fallback-quotes.json`, { cache: "no-cache" });
    if (!res.ok) throw new Error("Both live and fallback quotes failed");
    const json = await res.json();
    const snapshot = (json?.quotes || {}) as Record<string, Quote>;
    const quotes: Record<string, Quote> = {};
    for (const [sym, q] of Object.entries(snapshot)) {
      quotes[sym] = { ...q, previousClose: sessionBaseline(q.last, q.previousClose, q.change, q.changePct) };
    }
    return {
      quotes,
      isFallback: true,
      fetchedAt: json?.fetchedAt ? Date.parse(json.fetchedAt) : Date.now(),
    };
  }
}

export function normalizeBars(rawBars: Array<{ tradeTimeinMills?: unknown; close?: unknown }>): PriceBar[] {
  const map = new Map<number, number>();
  for (const b of rawBars) {
    const t = Number(b.tradeTimeinMills);
    const c = parseNum(b.close);
    if (Number.isFinite(t) && t > 0 && Number.isFinite(c) && c > 0) {
      map.set(t, c);
    }
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([t, close]) => ({ t, close }));
}

export async function fetchSymbolBars(
  symbol: string,
  cnbcKey: CnbcChartKey,
  forceRefresh = false
): Promise<{ bars: PriceBar[]; isFallback: boolean }> {
  const cacheKey = `${cnbcKey}:${symbol}`;
  if (!forceRefresh && chartCache.has(cacheKey)) {
    return { bars: chartCache.get(cacheKey)!, isFallback: false };
  }
  if (!forceRefresh && inFlightCache.has(cacheKey)) {
    return inFlightCache.get(cacheKey)!;
  }

  const promise = (async () => {
    const base = `https://ts-api.cnbc.com/harmony/app/charts/${cnbcKey}.json?symbol=${encodeURIComponent(
      symbol
    )}`;

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const url = `${base}&_=${Date.now()}-${attempt}`;
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const rawBars = json?.barData?.priceBars || [];
        const bars = normalizeBars(rawBars);
        if (bars.length > 0) {
          chartCache.set(cacheKey, bars);
          return { bars, isFallback: false };
        }
        throw new Error("Empty bars");
      } catch (err) {
        lastErr = err;
        if (attempt < 2) await sleep(250 * (attempt + 1));
      }
    }
    void lastErr;

    // Fallback is display-only. Never store it in the live chart cache,
    // otherwise a transient CNBC failure would pin stale history forever.
    const fb = await loadFallbackHistory();
    const compact = fb?.[cnbcKey]?.[symbol] || [];
    const bars: PriceBar[] = compact
      .filter((p) => Array.isArray(p) && p.length >= 2 && p[1] > 0)
      .map(([t, close]) => ({ t, close }))
      .sort((a, b) => a.t - b.t);
    return { bars, isFallback: true };
  })();

  inFlightCache.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    inFlightCache.delete(cacheKey);
  }
}

export async function fetchPortfolioBars(
  symbols: string[],
  range: RangeKey,
  forceRefresh = false,
  onSymbol?: (sym: string, bars: PriceBar[], isFallback: boolean) => void
): Promise<{ barsBySymbol: Record<string, PriceBar[]>; isFallback: boolean; fallbackCount: number; fallbackSymbols: string[] }> {
  const cnbcKey = rangeToCnbcKey(range);
  let fallbackCount = 0;
  const fallbackSymbols: string[] = [];

  // Gentle concurrency (3 + 30ms stagger) avoids Akamai WAF burst blocks on CNBC
  const results = await mapLimit(symbols, 3, 30, async (sym) => {
    const r = await fetchSymbolBars(sym, cnbcKey, forceRefresh);
    onSymbol?.(sym, r.bars, r.isFallback);
    if (r.isFallback) {
      fallbackCount++;
      fallbackSymbols.push(sym);
    }
    return [sym, r.bars] as const;
  });

  const barsBySymbol: Record<string, PriceBar[]> = {};
  for (const [sym, bars] of results) {
    barsBySymbol[sym] = bars;
  }

  return {
    barsBySymbol,
    isFallback: fallbackCount > Math.floor(symbols.length / 2),
    fallbackCount,
    fallbackSymbols,
  };
}

type FallbackRanges = Record<string, Record<string, [number, number][]>>;

/** Preload same-origin fallback history into memory so range switches render instantly. */
export function preloadFallbackHistory(): Promise<FallbackRanges | null> {
  return loadFallbackHistory() as Promise<FallbackRanges | null>;
}

function compactToBars(compact: [number, number][] | undefined): PriceBar[] {
  if (!compact) return [];
  return compact
    .filter((p) => Array.isArray(p) && p.length >= 2 && p[1] > 0)
    .map(([t, close]) => ({ t, close }))
    .sort((a, b) => a.t - b.t);
}

/** Synchronous read of already-preloaded fallback bars. Returns null until preload finishes. */
export function peekFallbackPortfolioBars(
  symbols: string[],
  cnbcKey: CnbcChartKey
): Record<string, PriceBar[]> | null {
  if (!fallbackRangesCache) return null;
  const bySymbol: Record<string, PriceBar[]> = {};
  for (const sym of symbols) {
    bySymbol[sym] = compactToBars(fallbackRangesCache[cnbcKey]?.[sym]);
  }
  return bySymbol;
}

export async function getFallbackPortfolioBars(
  symbols: string[],
  cnbcKey: CnbcChartKey
): Promise<Record<string, PriceBar[]> | null> {
  await loadFallbackHistory();
  return peekFallbackPortfolioBars(symbols, cnbcKey);
}

export async function getFallbackSymbolBars(
  symbol: string,
  cnbcKey: CnbcChartKey
): Promise<PriceBar[]> {
  const fb = await loadFallbackHistory();
  return compactToBars(fb?.[cnbcKey]?.[symbol]);
}

/**
 * Daily closes used as the 1W reference. The same-origin snapshot is enough when it reaches the last closed
 * session; otherwise ask CNBC. `complete` is false when a holding has no close for the agreed baseline day, so
 * the caller can say so and retry instead of quietly measuring from another day.
 */
export async function fetchDailyCloses(
  symbols: string[],
  session: WeekSession
): Promise<{ bars: Record<string, PriceBar[]>; complete: boolean }> {
  const fb = await loadFallbackHistory();
  let calendarKnown = false;
  const pairs = await mapLimit(symbols, 3, 0, async (sym) => {
    const snapshot = compactToBars(fb?.["1Y"]?.[sym]);
    if (dailyBarsReach(snapshot, session.before)) {
      calendarKnown = true;
      return [sym, snapshot] as const;
    }
    const live = await fetchSymbolBars(sym, "1Y");
    if (!live.isFallback) calendarKnown = true;
    return [sym, live.bars] as const;
  });
  const bars = Object.fromEntries(pairs);
  const anchorKey = weekAnchorDate(session, bars);
  const covered = symbols.every((sym) => bars[sym].some((b) => getEtParts(b.t).dateKey === anchorKey));
  return { bars, complete: calendarKnown && covered };
}

export function isUsMarketRegularHours(quotes?: Record<string, Quote>): boolean {
  if (quotes) {
    const statuses = Object.values(quotes)
      .map((q) => (q.marketStatus || "").toUpperCase())
      .filter(Boolean);
    if (statuses.some((st) => st.includes("POST") || st.includes("CLOSED") || st.includes("PRE") || st.includes("AFTER"))) {
      return false;
    }
  }
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value || "";
  if (weekday === "Sat" || weekday === "Sun") return false;
  const hour = Number(parts.find((p) => p.type === "hour")?.value || "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value || "0");
  const mins = hour * 60 + minute;
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}

export interface SymbolLookup {
  symbol: string;
  /** Company or fund name from the quote feed; empty when the feed does not give one. */
  name: string;
  exchange: string;
  last: number;
  /** Present only for a live last trade; absent for cached snapshots and previous closes. */
  lastTime?: string;
  marketStatus?: string;
}

export type LookupResult =
  | { status: "found"; info: SymbolLookup }
  | { status: "notfound" }
  | { status: "error" };

/**
 * Looks up one ticker with the same CNBC quote feed the holdings use.
 * "notfound" means the feed answered but has no such symbol; "error" means the feed could not be reached.
 */
export async function lookupSymbol(raw: string): Promise<LookupResult> {
  const symbol = raw.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol)) return { status: "notfound" };
  const url =
    `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(
      symbol
    )}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const rawList = json?.FormattedQuoteResult?.FormattedQuote;
    const arr: Array<Record<string, unknown>> = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
    const q = arr.find((item) => String(item.symbol || "").toUpperCase() === symbol) || arr[0];
    if (!q || Number(q.code) === 1) return { status: "notfound" };
    const last = parseNum(q.last);
    const prev = parseNum(q.previous_day_closing);
    const price = Number.isFinite(last) && last > 0 ? last : prev;
    if (!Number.isFinite(price) || price <= 0) return { status: "notfound" };
    const name = String(q.name || q.altName || q.onAirName || "").trim();
    return {
      status: "found",
      info: {
        symbol,
        name: name === symbol ? "" : name,
        exchange: String(q.exchange || "").trim(),
        last: price,
        ...(Number.isFinite(last) && last > 0
          ? { lastTime: String(q.last_time || ""), marketStatus: String(q.curmktstatus || "") }
          : {}),
      },
    };
  } catch {
    // Live feed unreachable: a symbol in the saved snapshot can still be confirmed.
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}fallback-quotes.json`, { cache: "no-cache" });
      if (res.ok) {
        const json = await res.json();
        const q = (json?.quotes || {})[symbol] as Quote | undefined;
        if (q && Number.isFinite(q.last) && q.last > 0) {
          return { status: "found", info: { symbol, name: "", exchange: "", last: q.last } };
        }
      }
    } catch {}
    return { status: "error" };
  }
}
