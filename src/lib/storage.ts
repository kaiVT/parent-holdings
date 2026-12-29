import { BASE_HOLDINGS, type BaseHolding } from "../data/holdings";
import type { Locale, MetricKey } from "../data/i18n";

export const LOCALE_KEY = "parent-holdings.locale.v1";
export const OVERLAY_KEY = "parent-holdings.overlay.v1";
export const METRIC_KEY = "parent-holdings.metric.v1";
export const THEME_KEY = "parent-holdings.theme.v1";
export type ThemePref = "system" | "light" | "dark";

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
