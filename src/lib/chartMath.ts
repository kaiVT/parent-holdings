import type { BaseHolding } from "../data/holdings";
import type { Locale, RangeKey } from "../data/i18n";
import type { PriceBar, Quote } from "./market";

export interface ChartPoint {
  t: number; // UTC epoch ms
  value: number;
  xFrac: number; // 0..1 along chart width
}

export interface ChartSeries {
  points: ChartPoint[];
  baseline: number;
  currentValue: number;
  change: number;
  changePct: number;
  isUp: boolean;
  isIntradayProportional: boolean;
  /** True when live quote is >20 min ahead of the last verified intraday bar. */
  staleGap: boolean;
  historyAsOf: number | null;
}

const etPartsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export interface EtParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dateKey: string; // YYYY-MM-DD
  minutesOfDay: number; // hour*60 + minute
}

export function getEtParts(epochMs: number): EtParts {
  const parts = etPartsFormatter.formatToParts(new Date(epochMs));
  let year = 2026;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value) % 24;
    else if (p.type === "minute") minute = Number(p.value);
  }
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return {
    year,
    month,
    day,
    hour,
    minute,
    dateKey: `${year}-${mm}-${dd}`,
    minutesOfDay: hour * 60 + minute,
  };
}

/**
 * Compute exact UTC epoch ms for a given America/New_York wall clock time (year, month, day, hour, minute).
 * Works across both EST (UTC-5) and EDT (UTC-4) transitions.
 */
export function etWallClockToEpoch(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): number {
  // Initial guess assuming EST (-5h => +5h UTC)
  let guess = Date.UTC(year, month - 1, day, hour + 5, minute, 0, 0);
  for (let i = 0; i < 3; i++) {
    const p = getEtParts(guess);
    const desiredMins = Date.UTC(year, month - 1, day, hour, minute) / 60000;
    const actualMins = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 60000;
    const diffMins = desiredMins - actualMins;
    if (diffMins === 0) break;
    guess += diffMins * 60000;
  }
  return guess;
}

const RTH_OPEN_MIN = 9 * 60 + 30; // 570 (9:30 AM ET)
const RTH_CLOSE_MIN = 16 * 60; // 960 (4:00 PM ET)

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function parseQuoteTimeMs(quotes: Record<string, Quote>): number {
  let latest = 0;
  for (const q of Object.values(quotes)) {
    if (q.lastTime) {
      const ms = Date.parse(q.lastTime);
      if (Number.isFinite(ms) && ms > latest) latest = ms;
    }
  }
  return latest || Date.now();
}

function filterRthBars(bars: PriceBar[], dateKey?: string): PriceBar[] {
  const out: PriceBar[] = [];
  for (const b of bars) {
    const p = getEtParts(b.t);
    if (dateKey && p.dateKey !== dateKey) continue;
    if (p.minutesOfDay >= RTH_OPEN_MIN && p.minutesOfDay <= RTH_CLOSE_MIN) {
      out.push(b);
    }
  }
  return out;
}

function findLatestRthDate(barsBySymbol: Record<string, PriceBar[]>): string | null {
  let latestDate = "";
  for (const bars of Object.values(barsBySymbol)) {
    for (let i = bars.length - 1; i >= 0; i--) {
      const p = getEtParts(bars[i].t);
      if (p.minutesOfDay >= RTH_OPEN_MIN && p.minutesOfDay <= RTH_CLOSE_MIN) {
        if (p.dateKey > latestDate) latestDate = p.dateKey;
        break;
      }
    }
  }
  return latestDate || null;
}

export function buildPortfolioSeries1D(
  positions: BaseHolding[],
  quotes: Record<string, Quote>,
  barsBySymbol: Record<string, PriceBar[]>
): ChartSeries {
  let baseline = 0;
  let headlineTotal = 0;

  for (const pos of positions) {
    const q = quotes[pos.symbol];
    const prev = q?.previousClose ?? pos.averagePrice;
    const last = q?.last ?? pos.averagePrice;
    baseline += pos.quantity * prev;
    headlineTotal += pos.quantity * last;
  }

  const latestDate = findLatestRthDate(barsBySymbol);
  const quoteTimeMs = parseQuoteTimeMs(quotes);

  if (!latestDate) {
    const nowEt = getEtParts(quoteTimeMs);
    const openMs = etWallClockToEpoch(nowEt.year, nowEt.month, nowEt.day, 9, 30);
    const closeMs = etWallClockToEpoch(nowEt.year, nowEt.month, nowEt.day, 16, 0);
    const endT = clamp(quoteTimeMs, openMs, closeMs);
    const xEnd = clamp((endT - openMs) / (closeMs - openMs), 0.02, 1);
    const change = headlineTotal - baseline;
    const changePct = baseline > 0 ? (change / baseline) * 100 : 0;
    return {
      points: [
        { t: openMs, value: baseline, xFrac: 0 },
        { t: endT, value: headlineTotal, xFrac: xEnd },
      ],
      baseline,
      currentValue: headlineTotal,
      change,
      changePct,
      isUp: change >= 0,
      isIntradayProportional: true,
      staleGap: false,
      historyAsOf: null,
    };
  }

  const [yStr, mStr, dStr] = latestDate.split("-");
  const openMs = etWallClockToEpoch(Number(yStr), Number(mStr), Number(dStr), 9, 30);
  const closeMs = etWallClockToEpoch(Number(yStr), Number(mStr), Number(dStr), 16, 0);
  const sessionSpan = closeMs - openMs;

  const rthBySymbol: Record<string, PriceBar[]> = {};
  const timeSet = new Set<number>();

  for (const pos of positions) {
    const rth = filterRthBars(barsBySymbol[pos.symbol] || [], latestDate);
    rthBySymbol[pos.symbol] = rth;
    for (const b of rth) {
      timeSet.add(b.t);
    }
  }

  const sortedTimes = Array.from(timeSet).sort((a, b) => a - b);

  // Forward-fill pointer per holding (NEVER 0!)
  const pointers: Record<string, number> = {};
  for (const pos of positions) pointers[pos.symbol] = -1;

  const points: ChartPoint[] = [];

  for (const t of sortedTimes) {
    let total = 0;
    for (const pos of positions) {
      const bars = rthBySymbol[pos.symbol];
      let idx = pointers[pos.symbol];
      while (idx + 1 < bars.length && bars[idx + 1].t <= t) {
        idx++;
      }
      pointers[pos.symbol] = idx;
      const price =
        idx >= 0
          ? bars[idx].close
          : quotes[pos.symbol]?.previousClose ?? pos.averagePrice;
      total += pos.quantity * price;
    }
    points.push({
      t,
      value: total,
      xFrac: clamp((t - openMs) / sessionSpan, 0, 1),
    });
  }

  // Final point MUST equal exact live headlineTotal!
  const lastBarT = sortedTimes.length > 0 ? sortedTimes[sortedTimes.length - 1] : openMs;
  const qParts = getEtParts(quoteTimeMs);
  let finalT = lastBarT;
  if (qParts.dateKey === latestDate) {
    finalT = clamp(Math.max(lastBarT, quoteTimeMs), openMs, closeMs);
  } else if (qParts.dateKey > latestDate) {
    finalT = closeMs;
  }

  const finalPoint: ChartPoint = {
    t: finalT,
    value: headlineTotal,
    xFrac: clamp((finalT - openMs) / sessionSpan, 0, 1),
  };

  const lastHistT = points.length > 0 ? points[points.length - 1].t : lastBarT;
  const gapMs = finalT - lastHistT;
  const staleGap = points.length > 0 && gapMs > 20 * 60_000;

  if (!staleGap) {
    if (points.length > 0 && Math.abs(points[points.length - 1].t - finalT) < 30_000) {
      points[points.length - 1] = finalPoint;
    } else {
      points.push(finalPoint);
    }
  }

  const change = headlineTotal - baseline;
  const changePct = baseline > 0 ? (change / baseline) * 100 : 0;

  return {
    points,
    baseline,
    currentValue: headlineTotal,
    change,
    changePct,
    isUp: change >= 0,
    isIntradayProportional: true,
    staleGap,
    historyAsOf: lastHistT,
  };
}

export function buildPortfolioSeriesRange(
  range: RangeKey,
  positions: BaseHolding[],
  quotes: Record<string, Quote>,
  barsBySymbol: Record<string, PriceBar[]>
): ChartSeries {
  if (range === "1D") {
    return buildPortfolioSeries1D(positions, quotes, barsBySymbol);
  }

  let headlineTotal = 0;
  for (const pos of positions) {
    const q = quotes[pos.symbol];
    headlineTotal += pos.quantity * (q?.last ?? pos.averagePrice);
  }
  const liveTimeMs = parseQuoteTimeMs(quotes);

  if (range === "1W") {
    // 5 trading sessions, regular trading hours only
    const dateSet = new Set<string>();
    const rthBySymbol: Record<string, PriceBar[]> = {};
    for (const pos of positions) {
      const rth = filterRthBars(barsBySymbol[pos.symbol] || []);
      rthBySymbol[pos.symbol] = rth;
      for (const b of rth) {
        dateSet.add(getEtParts(b.t).dateKey);
      }
    }
    const allDates = Array.from(dateSet).sort();
    const keepDates = new Set(allDates.slice(-5));

    const timeSet = new Set<number>();
    for (const pos of positions) {
      rthBySymbol[pos.symbol] = rthBySymbol[pos.symbol].filter((b) =>
        keepDates.has(getEtParts(b.t).dateKey)
      );
      for (const b of rthBySymbol[pos.symbol]) {
        timeSet.add(b.t);
      }
    }

    let times = Array.from(timeSet).sort((a, b) => a - b);
    // Downsample to ~5-minute buckets if very dense (> 280 points)
    if (times.length > 280) {
      const bucketed = new Map<number, number>();
      for (const t of times) {
        const bucket = Math.floor(t / (5 * 60_000));
        bucketed.set(bucket, t);
      }
      times = Array.from(bucketed.values()).sort((a, b) => a - b);
    }

    const pointers: Record<string, number> = {};
    const earliestClose: Record<string, number> = {};
    for (const pos of positions) {
      pointers[pos.symbol] = -1;
      const symBars = rthBySymbol[pos.symbol];
      const allSymBars = barsBySymbol[pos.symbol] || [];
      earliestClose[pos.symbol] =
        symBars[0]?.close ??
        allSymBars[0]?.close ??
        quotes[pos.symbol]?.previousClose ??
        pos.averagePrice;
    }

    const rawPoints: Array<{ t: number; value: number }> = [];
    for (const t of times) {
      let total = 0;
      for (const pos of positions) {
        const bars = rthBySymbol[pos.symbol];
        let idx = pointers[pos.symbol];
        while (idx + 1 < bars.length && bars[idx + 1].t <= t) {
          idx++;
        }
        pointers[pos.symbol] = idx;
        const price = idx >= 0 ? bars[idx].close : earliestClose[pos.symbol];
        total += pos.quantity * price;
      }
      rawPoints.push({ t, value: total });
    }

    const lastWeekT = rawPoints.length > 0 ? rawPoints[rawPoints.length - 1].t : liveTimeMs;
    const weekGapMs = liveTimeMs - lastWeekT;
    const weekStale = rawPoints.length > 0 && weekGapMs > 20 * 60_000 && weekGapMs < 8 * 60 * 60_000;
    if (!weekStale) {
      if (
        rawPoints.length > 0 &&
        Math.abs(rawPoints[rawPoints.length - 1].t - liveTimeMs) < 60_000
      ) {
        rawPoints[rawPoints.length - 1] = { t: liveTimeMs, value: headlineTotal };
      } else {
        rawPoints.push({ t: liveTimeMs, value: headlineTotal });
      }
    }

    const n = Math.max(rawPoints.length - 1, 1);
    const points: ChartPoint[] = rawPoints.map((p, i) => ({
      ...p,
      xFrac: i / n,
    }));
    const baseline = points[0]?.value ?? headlineTotal;
    const change = headlineTotal - baseline;
    const changePct = baseline > 0 ? (change / baseline) * 100 : 0;
    return {
      points,
      baseline,
      currentValue: headlineTotal,
      change,
      changePct,
      isUp: change >= 0,
      isIntradayProportional: false,
      staleGap: weekStale,
      historyAsOf: lastWeekT,
    };
  }

  // Daily / Weekly ranges: 1M, 3M, YTD, 1Y, 5Y
  const nowEt = getEtParts(liveTimeMs);
  const nowUtcDate = Date.UTC(nowEt.year, nowEt.month - 1, nowEt.day);
  let cutoffDateKey: string;

  if (range === "YTD") {
    // Include last trading day of previous calendar year as anchor!
    cutoffDateKey = `${nowEt.year - 1}-12-26`;
  } else {
    const daysBack =
      range === "1M" ? 30 : range === "3M" ? 90 : range === "1Y" ? 365 : 365 * 5 + 2;
    const cut = new Date(nowUtcDate - daysBack * 86_400_000);
    const y = cut.getUTCFullYear();
    const m = String(cut.getUTCMonth() + 1).padStart(2, "0");
    const d = String(cut.getUTCDate()).padStart(2, "0");
    cutoffDateKey = `${y}-${m}-${d}`;
  }

  // Map each symbol's bars by ET dateKey (YYYY-MM-DD)
  const dateMapBySymbol: Record<string, Map<string, { t: number; close: number }>> = {};
  const earliestOverall: Record<string, number> = {};
  const allDateSet = new Set<string>();

  for (const pos of positions) {
    const bars = barsBySymbol[pos.symbol] || [];
    const m = new Map<string, { t: number; close: number }>();
    for (const b of bars) {
      const dk = getEtParts(b.t).dateKey;
      m.set(dk, b);
      allDateSet.add(dk);
    }
    dateMapBySymbol[pos.symbol] = m;
    earliestOverall[pos.symbol] =
      bars[0]?.close ??
      quotes[pos.symbol]?.previousClose ??
      quotes[pos.symbol]?.last ??
      pos.averagePrice;
  }

  const sortedAllDates = Array.from(allDateSet).sort();
  let windowDates: string[];

  if (range === "YTD") {
    const prevYearPrefix = `${nowEt.year - 1}-`;
    const curYearPrefix = `${nowEt.year}-`;
    const prevYearDates = sortedAllDates.filter((d) => d.startsWith(prevYearPrefix));
    const curYearDates = sortedAllDates.filter((d) => d.startsWith(curYearPrefix));
    const anchor = prevYearDates.length > 0 ? [prevYearDates[prevYearDates.length - 1]] : [];
    windowDates = [...anchor, ...curYearDates];
  } else {
    windowDates = sortedAllDates.filter((d) => d >= cutoffDateKey && d <= nowEt.dateKey);
  }

  // Track last known close per symbol across ALL dates up to each windowDate
  // Pre-IPO / missing-history back-fill: if a symbol has no bar on or before date d,
  // use its earliest available bar close (earliestOverall), NEVER 0!
  const lastKnown: Record<string, number> = {};
  for (const pos of positions) {
    lastKnown[pos.symbol] = earliestOverall[pos.symbol];
  }

  // Advance lastKnown through dates prior to windowDates[0]
  const firstWinDate = windowDates[0] || "";
  for (const d of sortedAllDates) {
    if (d >= firstWinDate) break;
    for (const pos of positions) {
      const bar = dateMapBySymbol[pos.symbol].get(d);
      if (bar) lastKnown[pos.symbol] = bar.close;
    }
  }

  const rawPoints: Array<{ t: number; value: number; dateKey: string }> = [];
  for (const d of windowDates) {
    let total = 0;
    let repT = 0;
    for (const pos of positions) {
      const bar = dateMapBySymbol[pos.symbol].get(d);
      if (bar) {
        lastKnown[pos.symbol] = bar.close;
        if (!repT) repT = bar.t;
      }
      total += pos.quantity * lastKnown[pos.symbol];
    }
    if (!repT) {
      const [yy, mm, dd] = d.split("-").map(Number);
      repT = etWallClockToEpoch(yy, mm, dd, 16, 0);
    }
    rawPoints.push({ t: repT, value: total, dateKey: d });
  }

  // Append or replace today's live point so final value === exact headlineTotal
  if (rawPoints.length > 0 && rawPoints[rawPoints.length - 1].dateKey === nowEt.dateKey) {
    rawPoints[rawPoints.length - 1] = {
      t: liveTimeMs,
      value: headlineTotal,
      dateKey: nowEt.dateKey,
    };
  } else {
    rawPoints.push({ t: liveTimeMs, value: headlineTotal, dateKey: nowEt.dateKey });
  }

  const n = Math.max(rawPoints.length - 1, 1);
  const points: ChartPoint[] = rawPoints.map((p, i) => ({
    t: p.t,
    value: p.value,
    xFrac: i / n,
  }));

  const baseline = points[0]?.value ?? headlineTotal;
  const change = headlineTotal - baseline;
  const changePct = baseline > 0 ? (change / baseline) * 100 : 0;

  return {
    points,
    baseline,
    currentValue: headlineTotal,
    change,
    changePct,
    isUp: change >= 0,
    isIntradayProportional: false,
    staleGap: false,
    historyAsOf: points.length ? points[points.length - 1].t : null,
  };
}

export function buildSingleStockSeries(
  range: RangeKey,
  holding: BaseHolding,
  quote: Quote | undefined,
  bars: PriceBar[]
): ChartSeries {
  const quotes: Record<string, Quote> = quote ? { [holding.symbol]: quote } : {};
  const singlePos: BaseHolding[] = [{ ...holding, quantity: 1 }];
  const barsBySymbol: Record<string, PriceBar[]> = { [holding.symbol]: bars };
  return buildPortfolioSeriesRange(range, singlePos, quotes, barsBySymbol);
}

export function buildSparkline1D(
  quote: Quote | undefined,
  bars: PriceBar[]
): { points: Array<{ x: number; y: number }>; baselineY: number; isUp: boolean } {
  const prev = quote?.previousClose ?? 0;
  const last = quote?.last ?? prev;
  const isUp = last >= prev;

  const latestDate = findLatestRthDate({ s: bars });
  const rth = latestDate ? filterRthBars(bars, latestDate) : [];

  if (!latestDate || rth.length === 0) {
    return {
      points: [
        { x: 0, y: 16 },
        { x: 100, y: 16 },
      ],
      baselineY: 16,
      isUp,
    };
  }

  const [yStr, mStr, dStr] = latestDate.split("-");
  const openMs = etWallClockToEpoch(Number(yStr), Number(mStr), Number(dStr), 9, 30);
  const closeMs = etWallClockToEpoch(Number(yStr), Number(mStr), Number(dStr), 16, 0);
  const span = closeMs - openMs;

  // Sample up to ~36 points for crisp mini sparkline
  const step = Math.max(1, Math.floor(rth.length / 36));
  const sampled: Array<{ t: number; v: number }> = [];
  for (let i = 0; i < rth.length; i += step) {
    sampled.push({ t: rth[i].t, v: rth[i].close });
  }
  const lastRth = rth[rth.length - 1];
  const quoteMs = quote?.lastTime ? Date.parse(quote.lastTime) : Date.now();
  const sparkGap = Number.isFinite(quoteMs) ? quoteMs - lastRth.t : 0;
  const sparkStale = sparkGap > 20 * 60_000;
  const endValue = sparkStale ? lastRth.close : last;
  if (sampled[sampled.length - 1]?.t !== lastRth.t) {
    sampled.push({ t: lastRth.t, v: endValue });
  } else {
    sampled[sampled.length - 1] = { t: lastRth.t, v: endValue };
  }

  const allVals = sampled.map((p) => p.v);
  if (prev > 0) allVals.push(prev);
  const minV = Math.min(...allVals);
  const maxV = Math.max(...allVals);
  const vSpan = maxV - minV || 1;

  const padY = 4;
  const h = 32;
  const toY = (v: number) => padY + (1 - (v - minV) / vSpan) * (h - padY * 2);

  const points = sampled.map((p) => ({
    x: clamp(((p.t - openMs) / span) * 100, 0, 100),
    y: toY(p.v),
  }));

  return {
    points,
    baselineY: prev > 0 ? toY(prev) : 16,
    isUp,
  };
}

export function formatEtTimestamp(
  epochMs: number,
  range: RangeKey,
  locale: Locale
): string {
  const date = new Date(epochMs);
  if (range === "1D") {
    if (locale === "zh") {
      const str = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "America/New_York",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).format(date);
      return `${str} 美东`;
    }
    const str = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(date);
    return `${str} ET`;
  }
  if (range === "1W") {
    if (locale === "zh") {
      const str = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "America/New_York",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).format(date);
      return `${str} 美东`;
    }
    const str = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(date);
    return `${str} ET`;
  }
  if (locale === "zh") {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).format(date);
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export function formatUpdatedEt(epochMs: number, locale: Locale): string {
  const date = new Date(epochMs);
  if (locale === "zh") {
    const t = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "America/New_York",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(date);
    return `${t} ET`;
  }
  const t = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
  return `${t} ET`;
}

export function formatMoney(n: number): string {
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return n < 0 ? `-$${formatted}` : `$${formatted}`;
}

export function formatSignedMoney(n: number): string {
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return n >= 0 ? `+$${formatted}` : `-$${formatted}`;
}

export function formatSignedPct(n: number): string {
  const sign = n >= 0 ? "+" : "-";
  return `${sign}${Math.abs(n).toFixed(2)}%`;
}

export function formatShares(qty: number): string {
  if (Number.isInteger(qty)) return String(qty);
  return Number(qty.toFixed(6)).toString();
}
