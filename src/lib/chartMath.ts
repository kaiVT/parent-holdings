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
  /** Point indexes where a new trading session starts (1W only): the line breaks there instead of drawing a cliff. */
  sessionStarts?: number[];
  /** Index of the regular-session close when after-hours points follow it (1D, #8). */
  extStart?: number;
  /** x fraction of the close (divider) when the axis runs to the end of after-hours. */
  closeFrac?: number;
  closeMin?: number;
  axisEndMin?: number;
  /** True when 1D renders today's live pre-market session starting at 4:00 AM ET. */
  isPreMarket?: boolean;
  /** x fraction of the 9:30 AM ET regular open divider (pre-market 1D axis). */
  openFrac?: number;
  /** x fraction of the 4:00 PM ET regular close tick (pre-market 1D axis). */
  closeTickFrac?: number;
}

export interface Extended1D {
  closeMin: number;
  extEndMin: number;
  /** Last moment drawn: now during after-hours, the end of after-hours at night / weekends. */
  drawUntilMs: number;
  /** Latest price per symbol (extended price, or its most recent valid price). */
  latest: Record<string, number>;
}

export interface PreMarket1D {
  todayKey: string;
  nowMs: number;
  latest: Record<string, number>;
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

/**
 * Before the open CNBC sends only a date ("2026-12-22"). Date.parse reads that as UTC midnight,
 * which is the previous evening in New York, so treat it as that session's 4:00 PM close.
 */
function parseQuoteTime(raw: string): number {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (dateOnly) {
    return etWallClockToEpoch(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), 16, 0);
  }
  return Date.parse(raw);
}

function parseQuoteTimeMs(quotes: Record<string, Quote>): number {
  let latest = 0;
  for (const q of Object.values(quotes)) {
    if (q.lastTime) {
      const ms = parseQuoteTime(q.lastTime);
      if (Number.isFinite(ms) && ms > latest) latest = ms;
    }
  }
  return latest || Date.now();
}

function shiftDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export interface WeekSession {
  /** Closed sessions counted for the baseline are strictly before this date. */
  before: string;
  /** How many sessions back from `before` the baseline close is. */
  back: number;
}

/**
 * "Past week" is measured from the official close five trading sessions before the latest one.
 * It depends only on the session date, never on which intraday bars happened to arrive.
 */
export function weekSession(quotes: Record<string, Quote>): WeekSession {
  const et = getEtParts(parseQuoteTimeMs(quotes));
  // Before the open the latest session is still the previous one.
  return { before: et.dateKey, back: et.minutesOfDay < RTH_OPEN_MIN ? 6 : 5 };
}

/** True when no weekday is missing between the last daily bar and the session. */
export function dailyBarsReach(bars: PriceBar[], before: string): boolean {
  if (bars.length === 0) return false;
  let day = shiftDateKey(getEtParts(bars[bars.length - 1].t).dateKey, 1);
  while (day < before) {
    const [y, m, d] = day.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (weekday !== 0 && weekday !== 6) return false;
    day = shiftDateKey(day, 1);
  }
  return true;
}

export function weekAnchorDate(session: WeekSession, dailyBySymbol: Record<string, PriceBar[]>): string {
  const dates = new Set<string>();
  for (const bars of Object.values(dailyBySymbol)) {
    for (const b of bars.slice(-15)) {
      const key = getEtParts(b.t).dateKey;
      if (key < session.before) dates.add(key);
    }
  }
  const sorted = Array.from(dates).sort();
  return sorted[sorted.length - session.back] ?? sorted[0] ?? shiftDateKey(session.before, -7);
}

export function lastBarOnOrBefore(bars: PriceBar[], dateKey: string): PriceBar | null {
  for (let i = bars.length - 1; i >= 0; i--) {
    if (getEtParts(bars[i].t).dateKey <= dateKey) return bars[i];
  }
  return null;
}

function filterRthBars(bars: PriceBar[], dateKey?: string, closeMin: number = RTH_CLOSE_MIN): PriceBar[] {
  const out: PriceBar[] = [];
  for (const b of bars) {
    const p = getEtParts(b.t);
    if (dateKey && p.dateKey !== dateKey) continue;
    if (p.minutesOfDay >= RTH_OPEN_MIN && p.minutesOfDay <= closeMin) {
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
  barsBySymbol: Record<string, PriceBar[]>,
  closeMin: number = RTH_CLOSE_MIN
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
    const closeMs = etWallClockToEpoch(nowEt.year, nowEt.month, nowEt.day, Math.floor(closeMin / 60), closeMin % 60);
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
  const closeMs = etWallClockToEpoch(Number(yStr), Number(mStr), Number(dStr), Math.floor(closeMin / 60), closeMin % 60);
  const sessionSpan = closeMs - openMs;

  const rthBySymbol: Record<string, PriceBar[]> = {};
  const timeSet = new Set<number>();

  for (const pos of positions) {
    const rth = filterRthBars(barsBySymbol[pos.symbol] || [], latestDate, closeMin);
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
  barsBySymbol: Record<string, PriceBar[]>,
  dailyBySymbol: Record<string, PriceBar[]> = {},
  closeMin: number = RTH_CLOSE_MIN
): ChartSeries {
  if (range === "1D") {
    return buildPortfolioSeries1D(positions, quotes, barsBySymbol, closeMin);
  }

  let headlineTotal = 0;
  for (const pos of positions) {
    const q = quotes[pos.symbol];
    headlineTotal += pos.quantity * (q?.last ?? pos.averagePrice);
  }
  const liveTimeMs = parseQuoteTimeMs(quotes);

  if (range === "1W") {
    // Baseline = official close five sessions before the latest one. CNBC samples its 5-minute bars on a
    // different minute for each request, so the first bar of the window is not a stable reference.
    const anchorKey = weekAnchorDate(weekSession(quotes), dailyBySymbol);
    const rthBySymbol: Record<string, PriceBar[]> = {};
    const startPrice: Record<string, number> = {};
    const timeSet = new Set<number>();
    let anchorDate = "";
    for (const pos of positions) {
      const rth = filterRthBars(barsBySymbol[pos.symbol] || [], undefined, closeMin);
      const daily = dailyBySymbol[pos.symbol] || [];
      const anchorBar =
        lastBarOnOrBefore(daily, anchorKey) ?? lastBarOnOrBefore(rth, anchorKey) ?? daily[0] ?? rth[0];
      startPrice[pos.symbol] = anchorBar?.close ?? quotes[pos.symbol]?.previousClose ?? pos.averagePrice;
      if (anchorBar) {
        const dk = getEtParts(anchorBar.t).dateKey;
        if (dk <= anchorKey && dk > anchorDate) anchorDate = dk;
      }
      rthBySymbol[pos.symbol] = rth.filter((b) => getEtParts(b.t).dateKey > anchorKey);
      for (const b of rthBySymbol[pos.symbol]) timeSet.add(b.t);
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

    const [ay, am, ad] = (anchorDate || anchorKey).split("-").map(Number);
    const baseline = positions.reduce((sum, pos) => sum + pos.quantity * startPrice[pos.symbol], 0);
    const rawPoints: Array<{ t: number; value: number }> = [
      { t: etWallClockToEpoch(ay, am, ad, 16, 0), value: baseline },
    ];

    const pointers: Record<string, number> = {};
    for (const pos of positions) pointers[pos.symbol] = -1;
    for (const t of times) {
      let total = 0;
      for (const pos of positions) {
        const bars = rthBySymbol[pos.symbol];
        let idx = pointers[pos.symbol];
        while (idx + 1 < bars.length && bars[idx + 1].t <= t) {
          idx++;
        }
        pointers[pos.symbol] = idx;
        total += pos.quantity * (idx >= 0 ? bars[idx].close : startPrice[pos.symbol]);
      }
      rawPoints.push({ t, value: total });
    }

    // A quote stamped after 4:00 PM still carries the closing price, so it belongs at the close.
    const liveEt = getEtParts(liveTimeMs);
    const liveT =
      liveEt.minutesOfDay > RTH_CLOSE_MIN
        ? etWallClockToEpoch(liveEt.year, liveEt.month, liveEt.day, 16, 0)
        : liveTimeMs;
    const lastWeekT = rawPoints[rawPoints.length - 1].t;
    const weekGapMs = liveT - lastWeekT;
    const weekStale = times.length > 0 && weekGapMs > 20 * 60_000 && weekGapMs < 8 * 60 * 60_000;
    if (!weekStale) {
      if (times.length > 0 && weekGapMs < 60_000) {
        rawPoints[rawPoints.length - 1] = { t: Math.max(liveT, lastWeekT), value: headlineTotal };
      } else {
        rawPoints.push({ t: liveT, value: headlineTotal });
      }
    }

    const sessionStarts: number[] = [];
    let prevKey = "";
    rawPoints.forEach((p, i) => {
      const dk = getEtParts(p.t).dateKey;
      if (i > 0 && dk !== prevKey) sessionStarts.push(i);
      prevKey = dk;
    });
    // Leave a little space where the market was closed overnight.
    const gapSteps = Math.max(1, rawPoints.length * 0.012);
    const starts = new Set(sessionStarts.slice(1));
    const totalSteps = Math.max(rawPoints.length - 1 + starts.size * gapSteps, 1);
    let step = -1;
    const points: ChartPoint[] = rawPoints.map((p, i) => {
      step += starts.has(i) ? 1 + gapSteps : 1;
      return { ...p, xFrac: step / totalSteps };
    });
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
      sessionStarts,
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
  bars: PriceBar[],
  dailyBars: PriceBar[] = [],
  closeMin: number = RTH_CLOSE_MIN
): ChartSeries {
  const quotes: Record<string, Quote> = quote ? { [holding.symbol]: quote } : {};
  const singlePos: BaseHolding[] = [{ ...holding, quantity: 1 }];
  const barsBySymbol: Record<string, PriceBar[]> = { [holding.symbol]: bars };
  return buildPortfolioSeriesRange(range, singlePos, quotes, barsBySymbol, {
    [holding.symbol]: dailyBars,
  }, closeMin);
}

export function buildSingleStockSeries1DExtended(
  holding: BaseHolding,
  quote: Quote | undefined,
  bars: PriceBar[],
  ext: Extended1D
): ChartSeries {
  const quotes: Record<string, Quote> = quote ? { [holding.symbol]: quote } : {};
  return buildPortfolioSeries1DExtended([{ ...holding, quantity: 1 }], quotes, { [holding.symbol]: bars }, ext);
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
  const quoteMs = quote?.lastTime ? parseQuoteTime(quote.lastTime) : Date.now();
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

export interface AxisTick {
  xFrac: number;
  label: string;
}

/** Date ticks for every range except 1D (which has fixed 9:30 / 12:45 / 4:00 labels). */
export function buildAxisTicks(series: ChartSeries, locale: Locale): AxisTick[] {
  const pts = series.points;
  if (pts.length < 2) return [];
  const monthDay = (ms: number) => {
    const p = getEtParts(ms);
    return `${p.month}/${p.day}`;
  };

  if (series.sessionStarts?.length) {
    const starts = series.sessionStarts;
    const ticks: AxisTick[] = [];
    starts.forEach((start, i) => {
      const end = i + 1 < starts.length ? starts[i + 1] - 1 : pts.length - 1;
      const xFrac = (pts[start].xFrac + pts[end].xFrac) / 2;
      const prev = ticks[ticks.length - 1];
      if (prev && xFrac - prev.xFrac < 0.11) return;
      ticks.push({ xFrac, label: monthDay(pts[start].t) });
    });
    return ticks;
  }

  const spanDays = (pts[pts.length - 1].t - pts[0].t) / 86_400_000;
  const monthYear = (ms: number) => {
    const p = getEtParts(ms);
    const yy = String(p.year).slice(2);
    if (locale === "zh") return `${yy}年${p.month}月`;
    const mon = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short" }).format(ms);
    return `${mon} ’${yy}`;
  };
  const fmt = spanDays < 130 ? monthDay : monthYear;
  const ticks: AxisTick[] = [];
  for (let i = 0; i < 5; i++) {
    const p = pts[Math.round(((pts.length - 1) * i) / 4)];
    const label = fmt(p.t);
    if (ticks.some((tk) => tk.label === label)) continue;
    ticks.push({ xFrac: p.xFrac, label });
  }
  return ticks;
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
  return Number(qty.toFixed(4)).toString();
}

/** Portfolio weight; a real but tiny position reads "<0.1%" instead of "0.0%". */
export function formatWeight(pct: number, digits: number): string {
  if (pct > 0 && pct < 0.1) return "<0.1%";
  return `${pct.toFixed(digits)}%`;
}

/**
 * 1D series with the after-hours session appended (#8). The regular part is the unchanged 1D curve,
 * scaled so the close sits at closeFrac of the width; after-hours points follow up to drawUntilMs,
 * and the last point equals the latest-price total.
 */
export function buildPortfolioSeries1DExtended(
  positions: BaseHolding[],
  quotes: Record<string, Quote>,
  barsBySymbol: Record<string, PriceBar[]>,
  ext: Extended1D
): ChartSeries {
  const base = buildPortfolioSeries1D(positions, quotes, barsBySymbol, ext.closeMin);
  const latestDate = findLatestRthDate(barsBySymbol);
  if (!latestDate || base.points.length === 0) return base;
  const [y, m, d] = latestDate.split("-").map(Number);
  const openMs = etWallClockToEpoch(y, m, d, 9, 30);
  const closeMs = etWallClockToEpoch(y, m, d, Math.floor(ext.closeMin / 60), ext.closeMin % 60);
  const endMs = etWallClockToEpoch(y, m, d, Math.floor(ext.extEndMin / 60), ext.extEndMin % 60);
  const span = endMs - openMs;
  const closeFrac = (closeMs - openMs) / span;
  const xOf = (t: number) => clamp((t - openMs) / span, 0, 1);

  const points: ChartPoint[] = base.points.map((p) => ({ ...p, xFrac: p.xFrac * closeFrac }));
  const lastReg = points[points.length - 1];
  if (lastReg.t < closeMs - 60_000) {
    points.push({ t: closeMs, value: base.currentValue, xFrac: closeFrac });
  } else {
    points[points.length - 1] = { ...lastReg, t: closeMs, value: base.currentValue, xFrac: closeFrac };
  }
  const extStart = points.length - 1;

  const until = Math.min(ext.drawUntilMs, endMs);
  const bySym: Record<string, PriceBar[]> = {};
  const timeSet = new Set<number>();
  for (const pos of positions) {
    const bars = (barsBySymbol[pos.symbol] || []).filter((b) => {
      const p = getEtParts(b.t);
      return p.dateKey === latestDate && b.t > closeMs && b.t <= until && p.minutesOfDay <= ext.extEndMin;
    });
    bySym[pos.symbol] = bars;
    for (const b of bars) timeSet.add(b.t);
  }
  const times = Array.from(timeSet).sort((a, b) => a - b);
  const closePrice = (sym: string, avg: number) => quotes[sym]?.last ?? avg;
  const ptr: Record<string, number> = {};
  for (const pos of positions) ptr[pos.symbol] = -1;
  for (const t of times) {
    let total = 0;
    for (const pos of positions) {
      const bars = bySym[pos.symbol];
      let idx = ptr[pos.symbol];
      while (idx + 1 < bars.length && bars[idx + 1].t <= t) idx++;
      ptr[pos.symbol] = idx;
      const price = idx >= 0 ? bars[idx].close : closePrice(pos.symbol, pos.averagePrice);
      total += pos.quantity * (price > 0 ? price : closePrice(pos.symbol, pos.averagePrice));
    }
    points.push({ t, value: total, xFrac: xOf(t) });
  }

  let latestTotal = 0;
  for (const pos of positions) {
    const p = ext.latest[pos.symbol];
    latestTotal += pos.quantity * (Number.isFinite(p) && p > 0 ? p : closePrice(pos.symbol, pos.averagePrice));
  }
  const lastT = points[points.length - 1].t;
  const finalT = Math.max(lastT, Math.min(Math.max(until, closeMs), endMs));
  if (points.length - 1 > extStart && Math.abs(lastT - finalT) < 30_000) {
    points[points.length - 1] = { t: finalT, value: latestTotal, xFrac: xOf(finalT) };
  } else {
    points.push({ t: finalT, value: latestTotal, xFrac: xOf(finalT) });
  }

  return {
    ...base,
    points,
    extStart,
    closeFrac,
    closeMin: ext.closeMin,
    axisEndMin: ext.extEndMin,
  };
}

/**
 * Robinhood-style 1D pre-market series: starts at 4:00 AM ET on the left against yesterday's
 * official close baseline, draws today's live pre-market curve up to `nowMs`, and leaves future
 * regular/after-hours space (9:30 AM -> 4:00 PM -> 8:00 PM ET) empty on the right.
 */
export function buildPortfolioSeries1DPreMarket(
  positions: BaseHolding[],
  quotes: Record<string, Quote>,
  barsBySymbol: Record<string, PriceBar[]>,
  pre: PreMarket1D
): ChartSeries {
  const PRE_START_MIN = 4 * 60;
  const EXT_END_MIN = 20 * 60;
  const [y, m, d] = pre.todayKey.split("-").map(Number);
  const preStartMs = etWallClockToEpoch(y, m, d, 4, 0);
  const openMs = etWallClockToEpoch(y, m, d, 9, 30);
  const closeMs = etWallClockToEpoch(y, m, d, 16, 0);
  const extEndMs = etWallClockToEpoch(y, m, d, 20, 0);
  const totalSpan = extEndMs - preStartMs;
  const xOf = (t: number) => clamp((t - preStartMs) / totalSpan, 0, 1);

  const openFrac = (openMs - preStartMs) / totalSpan;
  const closeTickFrac = (closeMs - preStartMs) / totalSpan;

  let baseline = 0;
  let latestTotal = 0;
  const closePriceOf = (sym: string, avg: number) => {
    const q = quotes[sym];
    return q && Number.isFinite(q.last) && q.last > 0 ? q.last : avg;
  };
  for (const pos of positions) {
    const close = closePriceOf(pos.symbol, pos.averagePrice);
    const live = pre.latest[pos.symbol];
    baseline += pos.quantity * close;
    latestTotal += pos.quantity * (Number.isFinite(live) && live > 0 ? live : close);
  }

  const until = clamp(pre.nowMs, preStartMs, openMs);
  const bySym: Record<string, PriceBar[]> = {};
  const timeSet = new Set<number>();
  let symbolsWithBars = 0;
  for (const pos of positions) {
    const bars = (barsBySymbol[pos.symbol] || []).filter((b) => {
      const p = getEtParts(b.t);
      return p.dateKey === pre.todayKey && b.t >= preStartMs && b.t <= until && p.minutesOfDay >= PRE_START_MIN && p.minutesOfDay <= RTH_OPEN_MIN;
    });
    bySym[pos.symbol] = bars;
    if (bars.length > 0) symbolsWithBars++;
    for (const b of bars) timeSet.add(b.t);
  }

  const points: ChartPoint[] = [{ t: preStartMs, value: baseline, xFrac: 0 }];
  const enoughBars = symbolsWithBars >= Math.max(1, Math.ceil(positions.length * 0.6));
  const times = enoughBars ? Array.from(timeSet).sort((a, b) => a - b) : [];
  const ptr: Record<string, number> = {};
  for (const pos of positions) ptr[pos.symbol] = -1;
  for (const t of times) {
    let total = 0;
    for (const pos of positions) {
      const bars = bySym[pos.symbol];
      let idx = ptr[pos.symbol];
      while (idx + 1 < bars.length && bars[idx + 1].t <= t) idx++;
      ptr[pos.symbol] = idx;
      const close = closePriceOf(pos.symbol, pos.averagePrice);
      const price = idx >= 0 && bars[idx].close > 0 ? bars[idx].close : close;
      total += pos.quantity * price;
    }
    if (t <= preStartMs + 30_000) {
      points[0] = { t: preStartMs, value: total, xFrac: 0 };
    } else {
      points.push({ t, value: total, xFrac: xOf(t) });
    }
  }

  const lastT = points[points.length - 1].t;
  const finalT = Math.max(lastT, until);
  if (points.length > 1 && Math.abs(lastT - finalT) < 30_000) {
    points[points.length - 1] = { t: finalT, value: latestTotal, xFrac: xOf(finalT) };
  } else {
    points.push({ t: finalT, value: latestTotal, xFrac: xOf(finalT) });
  }

  const change = latestTotal - baseline;
  const changePct = baseline > 0 ? (change / baseline) * 100 : 0;

  return {
    points,
    baseline,
    currentValue: latestTotal,
    change,
    changePct,
    isUp: change >= 0,
    isIntradayProportional: true,
    staleGap: false,
    historyAsOf: lastT,
    isPreMarket: true,
    openFrac,
    closeTickFrac,
    closeMin: RTH_CLOSE_MIN,
    axisEndMin: EXT_END_MIN,
  };
}
