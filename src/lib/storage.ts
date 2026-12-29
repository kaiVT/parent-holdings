import { BASE_HOLDINGS, type BaseHolding } from "../data/holdings";
import type { Locale, MetricKey } from "../data/i18n";

export const LOCALE_KEY = "parent-holdings.locale.v1";
export const OVERLAY_KEY = "parent-holdings.overlay.v1";
export const METRIC_KEY = "parent-holdings.metric.v1";
export const THEME_KEY = "parent-holdings.theme.v1";
export const BENCHMARK_KEY = "parent-holdings.benchmark.v1";
export const LIMIT_ORDERS_KEY = "parent-holdings.limitOrders.v1";
export const LIMIT_FILLS_KEY = "parent-holdings.limitFills.v1";
export type ThemePref = "system" | "light" | "dark";
export type BenchmarkPref = "none" | "SPY" | "QQQ";

export interface PositionOverride {
  quantity: number;
  averagePrice: number;
  removed?: boolean;
  /** Set for symbols the user added that are not part of BASE_HOLDINGS. */
  added?: boolean;
  /** Company name captured when the symbol was added. */
  name?: string;
}

export type PositionOverlayMap = Record<string, PositionOverride>;

/** A simulated limit buy. Fills at `targetPrice` once the price has traded at or below it. */
export interface LimitOrder {
  id: string;
  symbol: string;
  targetPrice: number;
  shares: number;
  /** Epoch ms when the order was placed. */
  placedAt: number;
  /** Company name, used when the fill creates a new holding. */
  name?: string;
}

/** A fill the user has not been shown yet. */
export interface LimitFill {
  id: string;
  symbol: string;
  shares: number;
  price: number;
  /** Holding after the fill. */
  quantity: number;
  averagePrice: number;
  filledAt: number;
}

export function loadLocale(): Locale {
  try {
    const v = localStorage.getItem(LOCALE_KEY);
    if (v === "zh" || v === "en") return v;
  } catch {}
  return "en";
}

export function saveLocale(locale: Locale): void {
  try {
    localStorage.setItem(LOCALE_KEY, locale);
  } catch {}
}

export function loadMetric(): MetricKey {
  try {
    const v = localStorage.getItem(METRIC_KEY) as MetricKey | null;
    if (
      v === "lastPrice" ||
      v === "percentChange" ||
      v === "equity" ||
      v === "todayReturn" ||
      v === "totalReturn" ||
      v === "totalPercentChange"
    ) {
      return v;
    }
  } catch {}
  return "percentChange";
}

export function saveMetric(metric: MetricKey): void {
  try {
    localStorage.setItem(METRIC_KEY, metric);
  } catch {}
}

export function loadOverlay(): PositionOverlayMap {
  try {
    const raw = localStorage.getItem(OVERLAY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed as PositionOverlayMap;
  } catch {}
  return {};
}

export function saveOverlay(overlay: PositionOverlayMap): void {
  try {
    localStorage.setItem(OVERLAY_KEY, JSON.stringify(overlay));
  } catch {}
}

export function applyOverlay(overlay: PositionOverlayMap): BaseHolding[] {
  const out: BaseHolding[] = [];
  for (const h of BASE_HOLDINGS) {
    const ov = overlay[h.symbol];
    if (ov) {
      if (ov.removed || ov.quantity <= 1e-8) continue;
      out.push({
        ...h,
        quantity: ov.quantity,
        averagePrice: ov.averagePrice,
      });
    } else {
      out.push(h);
    }
  }
  const base = new Set(BASE_HOLDINGS.map((h) => h.symbol));
  for (const [symbol, ov] of Object.entries(overlay)) {
    if (base.has(symbol) || !ov || !ov.added) continue;
    if (ov.removed || !(ov.quantity > 1e-8)) continue;
    const name = (ov.name || "").trim() || symbol;
    out.push({
      symbol,
      name,
      plainEn: name,
      plainZh: name,
      sleeve: "companies",
      quantity: ov.quantity,
      averagePrice: ov.averagePrice,
    });
  }
  return out;
}

const SYMBOL_RE = /^[A-Z][A-Z0-9.\-]{0,9}$/;

export function loadLimitOrders(): LimitOrder[] {
  try {
    const raw = localStorage.getItem(LIMIT_ORDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (o): o is LimitOrder =>
        o &&
        typeof o.id === "string" &&
        typeof o.symbol === "string" &&
        SYMBOL_RE.test(o.symbol) &&
        Number.isFinite(o.targetPrice) &&
        o.targetPrice > 0 &&
        Number.isFinite(o.shares) &&
        o.shares > 0 &&
        Number.isFinite(o.placedAt) &&
        o.placedAt > 0
    );
  } catch {
    return [];
  }
}

export function saveLimitOrders(orders: LimitOrder[]): void {
  try {
    localStorage.setItem(LIMIT_ORDERS_KEY, JSON.stringify(orders));
  } catch {}
}

export function loadLimitFills(): LimitFill[] {
  try {
    const raw = localStorage.getItem(LIMIT_FILLS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (f): f is LimitFill =>
        f && typeof f.id === "string" && typeof f.symbol === "string" && Number.isFinite(f.shares) && Number.isFinite(f.price)
    );
  } catch {
    return [];
  }
}

export function saveLimitFills(fills: LimitFill[]): void {
  try {
    localStorage.setItem(LIMIT_FILLS_KEY, JSON.stringify(fills));
  } catch {}
}

export function loadTheme(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "system" || v === "light" || v === "dark") return v;
  } catch {}
  return "system";
}

export function saveTheme(theme: ThemePref): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {}
}

export function resolveTheme(pref: ThemePref): "light" | "dark" {
  if (pref !== "system") return pref;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function loadBenchmark(): BenchmarkPref {
  try {
    const v = localStorage.getItem(BENCHMARK_KEY);
    if (v === "none" || v === "SPY" || v === "QQQ") return v;
  } catch {}
  return "none";
}

export function saveBenchmark(pref: BenchmarkPref): void {
  try {
    localStorage.setItem(BENCHMARK_KEY, pref);
  } catch {}
}
