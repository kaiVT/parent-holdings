import type { Locale } from "../data/i18n";
import { etWallClockToEpoch, getEtParts } from "./chartMath";
import type { PriceBar, Quote } from "./market";

/**
 * Market phase and extended-hours pricing (#8).
 *
 * The phase comes from the New York clock, the session date carried by the regular quotes and the
 * majority market status, so one odd symbol (HROW reports REG_MKT during pre-market) cannot flip it.
 * A weekend is never "regular"; a weekday whose quotes still belong to an earlier session after the
 * open is treated as a holiday.
 */
export type MarketPhase = "pre" | "regular" | "post" | "night" | "closed";

export const OPEN_MIN = 9 * 60 + 30;
export const NORMAL_CLOSE_MIN = 16 * 60;
export const PRE_START_MIN = 4 * 60;
/** After-hours lasts four hours after the close: 20:00 normally, 17:00 after a 13:00 early close. */
export const EXT_SESSION_MIN = 4 * 60;

export interface MarketState {
  phase: MarketPhase;
  /** Session date of the regular quotes (YYYY-MM-DD, ET). */
  sessionDate: string;
  todayKey: string;
  nowMin: number;
  /** Minute of day (ET) when the regular session closed / closes. */
  closeMin: number;
  /** Minute of day (ET) when after-hours trading ends. */
  extEndMin: number;
  /** True when extended prices may be applied to the totals. */
  useExtended: boolean;
  closeMs: number;
  extEndMs: number;
  nowMs: number;
}

function parts(dateKey: string): [number, number, number] {
  return dateKey.split("-").map(Number) as [number, number, number];
}

export function weekdayOf(dateKey: string): number {
  const [y, m, d] = parts(dateKey);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function atMinute(dateKey: string, minute: number): number {
  const [y, m, d] = parts(dateKey);
  return etWallClockToEpoch(y, m, d, Math.floor(minute / 60), minute % 60);
}

/** Regular quote time with a clock; NaN for a bare date (pre-market / weekend stamps). */
export function regularQuoteMs(q: Quote): number {
  const raw = (q.lastTime || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return NaN;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : NaN;
}

export function regularQuoteDate(q: Quote): string | null {
  const raw = (q.lastTime || "").trim();
  const dateOnly = /^(\d{4}-\d{2}-\d{2})$/.exec(raw);
  if (dateOnly) return dateOnly[1];
  const ms = Date.parse(raw);
  if (Number.isFinite(ms)) return getEtParts(ms).dateKey;
  return null;
}

function majority<T>(values: T[]): T | null {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: T | null = null;
  let bestN = 0;
  for (const [v, n] of counts) {
    if (n > bestN) {
      best = v;
      bestN = n;
    }
  }
  return best;
}

export function sessionDateOf(quotes: Record<string, Quote>): string | null {
  const dates = Object.values(quotes)
    .map(regularQuoteDate)
    .filter((d): d is string => Boolean(d));
  return majority(dates);
}

function statusKind(s: string): "pre" | "reg" | "post" | "closed" | "" {
  const u = (s || "").toUpperCase();
  if (!u) return "";
  if (u.includes("PRE")) return "pre";
  if (u.includes("POST") || u.includes("AFTER")) return "post";
  if (u.includes("CLOSED")) return "closed";
  if (u.includes("REG") || u.includes("OPEN")) return "reg";
  return "";
}

export function majorityStatus(quotes: Record<string, Quote>): string {
  return majority(Object.values(quotes).map((q) => statusKind(q.marketStatus)).filter(Boolean)) ?? "";
}

/**
 * Close minute of the session. Normally 16:00. On an early-close day the regular quotes are stamped
 * around 13:00 once trading has ended; take that stamp when most quotes agree on it.
 */
export function sessionCloseMin(quotes: Record<string, Quote>, sessionDate: string, sessionOver: boolean): number {
  if (!sessionOver) return NORMAL_CLOSE_MIN;
  const mins: number[] = [];
  for (const q of Object.values(quotes)) {
    if (regularQuoteDate(q) !== sessionDate) continue;
    const ms = regularQuoteMs(q);
    if (!Number.isFinite(ms)) continue;
    const p = getEtParts(ms);
    if (p.dateKey !== sessionDate) continue;
    mins.push(p.minutesOfDay);
  }
  if (mins.length === 0) return NORMAL_CLOSE_MIN;
  mins.sort((a, b) => a - b);
  const median = mins[Math.floor(mins.length / 2)];
  if (median >= OPEN_MIN + 60 && median < NORMAL_CLOSE_MIN - 20) {
    return Math.round(median / 30) * 30;
  }
  return NORMAL_CLOSE_MIN;
}

export function marketState(quotes: Record<string, Quote>, nowMs: number = Date.now()): MarketState {
  const now = getEtParts(nowMs);
  const todayKey = now.dateKey;
  const nowMin = now.minutesOfDay;
  const sessionDate = sessionDateOf(quotes) ?? todayKey;
  const maj = majorityStatus(quotes);
  const wd = weekdayOf(todayKey);
  const weekend = wd === 0 || wd === 6;

  let phase: MarketPhase;
  let closeMin = NORMAL_CLOSE_MIN;
  if (weekend || weekdayOf(sessionDate) === 0 || weekdayOf(sessionDate) === 6) {
    phase = "closed";
    closeMin = sessionCloseMin(quotes, sessionDate, true);
  } else if (sessionDate < todayKey) {
    closeMin = sessionCloseMin(quotes, sessionDate, true);
    if (nowMin < PRE_START_MIN) phase = "night";
    else if (nowMin < OPEN_MIN) phase = "pre";
    else phase = "closed"; // weekday holiday, or quotes not yet rolled over
  } else {
    // Session date is today: the regular session has started or finished today.
    const earlyClose = maj === "post" || maj === "closed";
    if (nowMin < OPEN_MIN) {
      phase = "pre";
      closeMin = sessionCloseMin(quotes, sessionDate, true);
    } else if (nowMin < NORMAL_CLOSE_MIN && !earlyClose) {
      phase = "regular";
    } else {
      closeMin = sessionCloseMin(quotes, sessionDate, true);
      phase = nowMin < closeMin + EXT_SESSION_MIN ? "post" : "night";
    }
  }
  const extEndMin = closeMin + EXT_SESSION_MIN;

  return {
    phase,
    sessionDate,
    todayKey,
    nowMin,
    closeMin,
    extEndMin,
    useExtended: phase !== "regular",
    closeMs: atMinute(sessionDate, closeMin),
    extEndMs: atMinute(sessionDate, extEndMin),
    nowMs,
  };
}

function shiftKey(dateKey: string, days: number): string {
  const [y, m, d] = parts(dateKey);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * When an extended price counts. After the session close, except overnight prints between the end of
 * after-hours and 4:00 AM ET on the next calendar day; pre-market prices the next morning count.
 */
export function extendedTimeUsable(t: number, state: MarketState): boolean {
  if (!Number.isFinite(t) || t <= state.closeMs) return false;
  if (t <= state.extEndMs + 60_000) return true;
  const p = getEtParts(t);
  if (p.dateKey === state.sessionDate) return false; // evening overnight session
  if (p.dateKey === shiftKey(state.sessionDate, 1) && p.minutesOfDay < PRE_START_MIN) return false;
  return true;
}

/** Last bar after the session close and at or before `limitMs`. */
function lastExtendedBar(bars: PriceBar[] | undefined, closeMs: number, limitMs: number, dateKey: string): PriceBar | null {
  if (!bars) return null;
  for (let i = bars.length - 1; i >= 0; i--) {
    const b = bars[i];
    if (b.t > limitMs) continue;
    if (b.t <= closeMs + 30_000) return null;
    return getEtParts(b.t).dateKey === dateKey ? b : null;
  }
  return null;
}

/**
 * Latest valid price of one holding outside the regular session.
 * The extended quote if it is finite, > 0, newer than the session close and not an overnight print after
 * the end of after-hours; otherwise the last after-hours bar; otherwise the regular close. Never 0.
 */
export function latestPrice(
  q: Quote | undefined,
  fallback: number,
  state: MarketState,
  bars1D: PriceBar[] | undefined
): number {
  const close = q && Number.isFinite(q.last) && q.last > 0 ? q.last : fallback;
  if (!state.useExtended || !q) return close;
  const ext = q.extPrice;
  const extT = q.extTimeMs;
  if (
    typeof ext === "number" &&
    Number.isFinite(ext) &&
    ext > 0 &&
    typeof extT === "number" &&
    Number.isFinite(extT) &&
    extT > state.closeMs &&
    extendedTimeUsable(extT, state)
  ) {
    return ext;
  }
  const overnight =
    typeof ext === "number" && ext > 0 && typeof extT === "number" && extT > state.extEndMs + 60_000 && !extendedTimeUsable(extT, state);
  const stampedAfterClose = typeof extT === "number" && extT > state.closeMs;
  if (overnight || !Number.isFinite(extT ?? NaN) || stampedAfterClose) {
    const limit = Math.min(state.nowMs, state.extEndMs);
    const bar = lastExtendedBar(bars1D, state.closeMs, limit, state.sessionDate);
    if (bar && Number.isFinite(bar.close) && bar.close > 0) return bar.close;
  }
  return close;
}

export function latestExtendedTimeMs(quotes: Record<string, Quote>, state: MarketState): number | null {
  let latest = 0;
  for (const q of Object.values(quotes)) {
    const t = q.extTimeMs;
    if (typeof t !== "number" || !Number.isFinite(t)) continue;
    if (!(typeof q.extPrice === "number" && q.extPrice > 0)) continue;
    if (!extendedTimeUsable(t, state)) continue;
    if (t > latest) latest = t;
  }
  if (!latest) {
    // Overnight-stamped quotes: the price shown is the end of after-hours.
    const anyOvernight = Object.values(quotes).some(
      (q) => typeof q.extTimeMs === "number" && q.extTimeMs > state.extEndMs + 60_000 && !extendedTimeUsable(q.extTimeMs, state) && (q.extPrice ?? 0) > 0
    );
    if (anyOvernight) return state.extEndMs;
  }
  return latest || null;
}

export function formatMinuteOfDay(min: number, locale: Locale): string {
  const h24 = Math.floor(min / 60);
  const m = String(min % 60).padStart(2, "0");
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  if (locale === "zh") {
    const period = h24 < 6 ? "凌晨" : h24 < 12 ? "上午" : h24 < 18 ? "下午" : "晚上";
    return `${period}${h12}:${m}`;
  }
  return `${h12}:${m} ${h24 < 12 ? "AM" : "PM"}`;
}

export function formatClockEt(ms: number, locale: Locale): string {
  return `${formatMinuteOfDay(getEtParts(ms).minutesOfDay, locale)} ET`;
}

export function formatDateShort(dateKey: string, locale: Locale): string {
  const [y, m, d] = parts(dateKey);
  if (locale === "zh") return `${m}/${d}`;
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(
    Date.UTC(y, m - 1, d)
  );
}

/** True when at least one holding has a usable extended price (quote or after-hours bar). */
export function hasAnyExtended(
  quotes: Record<string, Quote>,
  state: MarketState,
  bars1D: Record<string, PriceBar[]>
): boolean {
  if (!state.useExtended) return false;
  if (latestExtendedTimeMs(quotes, state) !== null) return true;
  for (const [sym, q] of Object.entries(quotes)) {
    if (Math.abs(latestPrice(q, q.last, state, bars1D[sym]) - q.last) > 1e-9) return true;
  }
  return false;
}

function shiftKeyDays(dateKey: string, days: number): string {
  const [y, m, d] = parts(dateKey);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function previousWeekday(dateKey: string): string {
  let k = shiftKeyDays(dateKey, -1);
  while (weekdayOf(k) === 0 || weekdayOf(k) === 6) k = shiftKeyDays(k, -1);
  return k;
}

/**
 * Session date (#9) that 1D bars must belong to. From the quotes once they are in; before that, from the
 * ET clock: today on a weekday from the open on, otherwise the previous weekday.
 */
export function expectedSessionDate(quotes: Record<string, Quote>, nowMs: number = Date.now()): string {
  if (Object.keys(quotes).length > 0) {
    const s = sessionDateOf(quotes);
    if (s) return s;
  }
  const now = getEtParts(nowMs);
  const wd = weekdayOf(now.dateKey);
  if (wd === 0 || wd === 6 || now.minutesOfDay < OPEN_MIN) return previousWeekday(now.dateKey);
  return now.dateKey;
}

/**
 * Trading session a 1D bar belongs to: evening after-hours and overnight prints stay on their own date;
 * prints after midnight and before 04:00 belong to the previous weekday's session.
 */
export function barSessionDate(t: number): string {
  const p = getEtParts(t);
  if (p.minutesOfDay < PRE_START_MIN) return previousWeekday(p.dateKey);
  return p.dateKey;
}

/** True when these 1D bars contain regular-session data of the expected session. */
export function barsMatchSession(bars: PriceBar[] | undefined, expected: string): boolean {
  if (!bars || bars.length === 0) return false;
  for (let i = bars.length - 1; i >= 0; i--) {
    const d = barSessionDate(bars[i].t);
    if (d === expected) return true;
    if (d < expected) return false;
  }
  return false;
}
