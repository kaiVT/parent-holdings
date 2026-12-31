import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { BaseHolding } from "../data/holdings";
import { COPY, type Locale, type MetricKey, type RangeKey } from "../data/i18n";
import {
  buildPortfolioSeriesRange,
  formatEtTimestamp,
  formatMoney,
  formatShares,
  formatSignedMoney,
  formatSignedPct,
  formatWeight,
  type ChartPoint,
} from "../lib/chartMath";
import { isUsMarketRegularHours, type PriceBar, type Quote } from "../lib/market";
import { buildPortfolioSeries1DExtended, buildPortfolioSeries1DPreMarket } from "../lib/chartMath";
import { useExtendedView } from "../lib/extendedView";
import { useValueFlash } from "../lib/useValueFlash";
import { buildBenchmarkOverlay, type BenchmarkPref } from "../lib/benchmark";
import { formatClockEt } from "../lib/session";
import type { ThemePref } from "../lib/storage";
import { InteractiveChart } from "../components/InteractiveChart";
import { RangeTabs } from "../components/RangeTabs";
import { ConcentrationCard } from "../components/ConcentrationCard";
import { Sparkline } from "../components/Sparkline";
import { DisplaySheet } from "../components/DisplaySheet";
import { ThemeSheet } from "../components/ThemeSheet";
import { AddStockSheet } from "../components/AddStockSheet";
import { LimitFillBanner, LimitOrdersSheet } from "../components/LimitControls";
import { RollingNumber } from "../components/RollingNumber";
import type { LimitFill, LimitOrder } from "../lib/storage";

interface Props {
  positions: BaseHolding[];
  quotes: Record<string, Quote>;
  bars1D: Record<string, PriceBar[]>;
  barsForRange: Record<string, PriceBar[]> | null;
  dailyCloses: Record<string, PriceBar[]> | null;
  weekMissing: boolean;
  range: RangeKey;
  onRangeChange: (r: RangeKey) => void;
  rangeLoading: boolean;
  locale: Locale;
  onLocaleChange: (loc: Locale) => void;
  metric: MetricKey;
  onMetricChange: (m: MetricKey) => void;
  theme: ThemePref;
  onThemeChange: (theme: ThemePref) => void;
  benchmark?: BenchmarkPref;
  onBenchmarkChange?: (b: BenchmarkPref) => void;
  benchmarkBars?: PriceBar[];
  benchmarkQuote?: Quote;
  updatedAt: number;
  isFallback: boolean;
  focusTarget?: "positions" | "search" | null;
  onClearFocusTarget?: () => void;
  onAddStock?: (symbol: string, shares: number, avgCost: number, name: string) => void;
  limitOrders?: LimitOrder[];
  limitFills?: LimitFill[];
  limitPrices?: Record<string, number>;
  onPlaceLimit?: (symbol: string, targetPrice: number, shares: number, name?: string, lookup?: import("../lib/market").SymbolLookup) => void;
  onCancelLimit?: (id: string) => void;
}

function formatCompactSignedDollar(n: number): string {
  if (Math.abs(n) < 0.005) return "$0.00";
  const sign = n > 0 ? "+" : "-";
  const abs = Math.abs(n);
  if (abs >= 10) {
    return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  }
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCompactUpdatedLines(epochMs: number, locale: Locale): [string, string] {
  const d = new Date(epochMs);
  if (locale === "zh") {
    const datePart = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "America/New_York",
      month: "numeric",
      day: "numeric",
    }).format(d);
    const timePart = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
    return [datePart, `${timePart} ET`];
  }
  const datePart = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
  }).format(d);
  const timePart = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(d);
  return [datePart, `${timePart} ET`];
}

export const HomePage: React.FC<Props> = ({
  positions,
  quotes,
  bars1D,
  barsForRange,
  dailyCloses,
  weekMissing,
  range,
  onRangeChange,
  rangeLoading,
  locale,
  onLocaleChange,
  metric,
  onMetricChange,
  theme,
  onThemeChange,
  benchmark = "none",
  onBenchmarkChange,
  benchmarkBars,
  benchmarkQuote,
  updatedAt,
  isFallback,
  focusTarget,
  onClearFocusTarget,
  onAddStock,
  limitOrders = [],
  limitFills = [],
  limitPrices = {},
  onPlaceLimit,
  onCancelLimit,
}) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState(() => {
    try { return sessionStorage.getItem("ph_home_query") || ""; } catch { return ""; }
  });
  const [searchOpen, setSearchOpen] = useState(() => {
    try { return sessionStorage.getItem("ph_home_search_open") === "1"; } catch { return false; }
  });

  useEffect(() => {
    try {
      sessionStorage.setItem("ph_home_query", query);
      sessionStorage.setItem("ph_home_search_open", searchOpen ? "1" : "0");
    } catch {}
  }, [query, searchOpen]);

  useEffect(() => {
    if (focusTarget) return;
    try {
      const saved = sessionStorage.getItem("ph_home_scroll_y");
      if (saved != null) {
        const y = Number(saved);
        sessionStorage.removeItem("ph_home_scroll_y");
        if (Number.isFinite(y) && y > 0) {
          window.scrollTo(0, y);
          requestAnimationFrame(() => window.scrollTo(0, y));
        }
      }
    } catch {}
  }, [focusTarget]);
  const [displayOpen, setDisplayOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [ordersOpen, setOrdersOpen] = useState(false);
  useEffect(() => {
    if (limitOrders.length === 0) setOrdersOpen(false);
  }, [limitOrders.length]);
  const [scrubPoint, setScrubPoint] = useState<ChartPoint | null>(null);

  const positionsRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const t = COPY[locale];

  useEffect(() => {
    setScrubPoint(null);
  }, [range]);

  // Focus only when the user opens search. Coming back from a stock with search still open must not refocus:
  // focusing the field scrolls the page to the top and loses the restored position.
  const searchWasOpenRef = useRef(searchOpen);
  useEffect(() => {
    if (searchOpen && !searchWasOpenRef.current) {
      setTimeout(() => searchInputRef.current?.focus(), 40);
    }
    searchWasOpenRef.current = searchOpen;
  }, [searchOpen]);

  useEffect(() => {
    if (!focusTarget) return;
    if (focusTarget === "positions") {
      positionsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (focusTarget === "search") {
      setSearchOpen(true);
      setTimeout(() => searchInputRef.current?.focus(), 120);
    }
    onClearFocusTarget?.();
  }, [focusTarget, onClearFocusTarget]);

  const ext = useExtendedView(positions, quotes, bars1D, isFallback);
  const ms = ext.state;

  const preMarket1DActive = range === "1D" && ext.extIsPre && ext.showExtended;

  const series = useMemo(() => {
    if (Object.keys(quotes).length === 0) return null;
    if (preMarket1DActive) {
      return buildPortfolioSeries1DPreMarket(positions, quotes, barsForRange ?? {}, {
        todayKey: ms.todayKey,
        nowMs: ms.nowMs,
        latest: ext.latest,
      });
    }
    if (!barsForRange) return null;
    if (range === "1W" && !dailyCloses) return null;
    if (range === "1D" && ext.showAfterHoursChart) {
      return buildPortfolioSeries1DExtended(positions, quotes, barsForRange, {
        closeMin: ms.closeMin,
        extEndMin: ms.extEndMin,
        drawUntilMs: ms.phase === "post" ? ms.nowMs : ms.extEndMs,
        latest: ext.latest,
      });
    }
    const base = buildPortfolioSeriesRange(range, positions, quotes, barsForRange, dailyCloses ?? {}, ms.closeMin);
    // Early-close day: label the 1D axis with the real close.
    if (range === "1D" && ms.closeMin !== 960) return { ...base, closeMin: ms.closeMin };
    return base;
  }, [range, preMarket1DActive, positions, quotes, barsForRange, dailyCloses, ext, ms]);

  const benchmarkOverlay = useMemo(() => {
    if (benchmark === "none" || !series) return null;
    return buildBenchmarkOverlay(
      series,
      benchmark,
      range,
      benchmarkBars,
      benchmarkQuote ?? quotes[benchmark],
      dailyCloses?.[benchmark]
    );
  }, [benchmark, series, range, benchmarkBars, benchmarkQuote, quotes, dailyCloses]);

  const liveTotal = ext.showExtended ? ext.latestTotal : ext.closeTotal;
  const hasQuotes = Object.keys(quotes).length > 0;

  const displayValue = scrubPoint
    ? scrubPoint.value
    : ext.showExtended
    ? liveTotal
    : series
    ? series.currentValue
    : liveTotal;
  // During pre-market 1D, headline Line 1 matches the live green/red curve (pre-market move vs yesterday's close),
  // and Line 2 shows yesterday's regular session context calmly below.
  const quoteDayChange = ext.closeTotal - ext.prevTotal;
  const extChange = ext.latestTotal - ext.closeTotal;
  const extPct = ext.closeTotal > 0 ? (extChange / ext.closeTotal) * 100 : 0;
  const extUp = extChange >= 0;

  const baseline =
    series?.baseline ?? (range === "1D" && hasQuotes && ext.prevTotal > 0 ? ext.prevTotal : displayValue);
  const closeBasedChange =
    range === "1D" ? ext.closeTotal - (series?.baseline ?? ext.prevTotal) : (series ? series.currentValue - series.baseline : 0);
  const displayChange = scrubPoint
    ? scrubPoint.value - baseline
    : preMarket1DActive
    ? extChange
    : range === "1D" && !series
    ? quoteDayChange
    : !series
    ? displayValue - baseline
    : closeBasedChange;
  const pctBase =
    !scrubPoint && preMarket1DActive && ext.closeTotal > 0
      ? ext.closeTotal
      : !scrubPoint && range === "1D" && !series && ext.prevTotal > 0
      ? ext.prevTotal
      : !scrubPoint && range !== "1D" && series
      ? series.baseline
      : baseline;
  // The change is shown once it can be known: 1D from the quotes, other ranges from their series.
  const changeShown = Boolean(series) || (range === "1D" && hasQuotes);
  const displayPct = pctBase > 0 ? (displayChange / pctBase) * 100 : 0;
  const periodLabel = scrubPoint
    ? formatEtTimestamp(scrubPoint.t, range, locale)
    : t.rangeLabels[range];
  const sessionIsToday = ms.sessionDate === ms.todayKey;
  const line1Label = scrubPoint
    ? periodLabel
    : preMarket1DActive
    ? t.preMarket
    : range === "1D"
    ? sessionIsToday
      ? t.rangeLabels["1D"]
      : t.lastSession
    : ext.showExtended
    ? `${t.rangeLabels[range]} · ${t.toClose}`
    : t.rangeLabels[range];
  const lastSessionPct = ext.prevTotal > 0 ? (quoteDayChange / ext.prevTotal) * 100 : 0;
  const lastSessionUp = quoteDayChange >= 0;
  const isUp = displayChange >= 0;


  const enrichedHoldings = useMemo(() => {
    const totalEq = liveTotal > 0 ? liveTotal : 1;
    const usePreMarketDelta = ext.extIsPre && ext.showExtended;
    return positions.map((h) => {
      const quote = quotes[h.symbol];
      const close = quote?.last ?? h.averagePrice;
      const last = ext.latest[h.symbol] ?? close;
      const prev = quote?.previousClose ?? close;
      const equity = h.quantity * last;
      const cost = h.quantity * h.averagePrice;
      const perShareToday = usePreMarketDelta
        ? last - close
        : quote
        ? quote.change
        : close - prev;
      const todayDollar = h.quantity * perShareToday;
      const todayPct = usePreMarketDelta
        ? close > 0
          ? ((last - close) / close) * 100
          : 0
        : quote
        ? quote.changePct
        : prev > 0
        ? ((close - prev) / prev) * 100
        : 0;
      const totalDollar = equity - cost;
      const totalPct = cost > 0 ? (totalDollar / cost) * 100 : 0;
      const weightPct = (equity / totalEq) * 100;
      return {
        holding: h,
        quote,
        last,
        equity,
        weightPct,
        todayDollar,
        todayPct,
        totalDollar,
        totalPct,
      };
    });
  }, [positions, quotes, liveTotal, ext]);

  const movers = useMemo(() => {
    if (enrichedHoldings.length === 0) {
      return { gainer: null, loser: null, drag: null };
    }
    const byPct = [...enrichedHoldings].sort(
      (a, b) => b.todayPct - a.todayPct || a.holding.symbol.localeCompare(b.holding.symbol)
    );
    const gainer = byPct[0];
    let loser = byPct[byPct.length - 1];
    if (byPct.length > 1 && loser.holding.symbol === gainer.holding.symbol) {
      loser = byPct[byPct.length - 2];
    }
    // Biggest drag: largest negative today's dollar P&L contribution (lowest todayDollar)
    const byDollar = [...enrichedHoldings].sort(
      (a, b) => a.todayDollar - b.todayDollar || a.holding.symbol.localeCompare(b.holding.symbol)
    );
    const drag = byDollar[0];
    return { gainer, loser, drag };
  }, [enrichedHoldings]);

  const sortedHoldings = useMemo(() => {
    const qLower = query.trim().toLowerCase();
    return enrichedHoldings
      .filter((item) => {
        if (!qLower) return true;
        return (
          item.holding.symbol.toLowerCase().includes(qLower) ||
          item.holding.name.toLowerCase().includes(qLower) ||
          (item.holding.nameZh ?? "").toLowerCase().includes(qLower) ||
          item.holding.plainEn.toLowerCase().includes(qLower) ||
          item.holding.plainZh.toLowerCase().includes(qLower)
        );
      })
      .sort((a, b) => b.equity - a.equity);
  }, [enrichedHoldings, query]);

  const heroFlash = useValueFlash(displayValue, !scrubPoint && (hasQuotes || Boolean(series)));
  const prevRowPricesRef = useRef<Record<string, number>>({});
  const rowFlashTimersRef = useRef<Record<string, number>>({});
  const [rowFlashes, setRowFlashes] = useState<Record<string, "up" | "down">>({});

  useEffect(() => {
    const prev = prevRowPricesRef.current;
    const changes: Array<[string, "up" | "down"]> = [];
    for (const item of enrichedHoldings) {
      const sym = item.holding.symbol;
      const val = item.last;
      if (!Number.isFinite(val) || val <= 0) continue;
      if (prev[sym] !== undefined && Math.abs(val - prev[sym]) >= 1e-4) {
        changes.push([sym, val > prev[sym] ? "up" : "down"]);
      }
      prev[sym] = val;
    }
    if (changes.length === 0) return;
    setRowFlashes((cur) => {
      const next = { ...cur };
      for (const [sym, dir] of changes) next[sym] = dir;
      return next;
    });
    for (const [sym] of changes) {
      if (rowFlashTimersRef.current[sym]) window.clearTimeout(rowFlashTimersRef.current[sym]);
      rowFlashTimersRef.current[sym] = window.setTimeout(() => {
        setRowFlashes((cur) => {
          if (!(sym in cur)) return cur;
          const next = { ...cur };
          delete next[sym];
          return next;
        });
      }, 650);
    }
  }, [enrichedHoldings]);

  useEffect(() => {
    return () => {
      Object.values(rowFlashTimersRef.current).forEach((id) => window.clearTimeout(id));
    };
  }, []);

  const marketOpen = ms.phase === "regular" && isUsMarketRegularHours(quotes);
  const closeClock =
    ms.closeMin === 960 ? t.closeTime : `${formatClockEt(ms.closeMs, locale)}`;
  const [updatedLine1, updatedLine2] = ext.showExtended
    ? [
        ext.extIsPre ? t.preMarketPrice : t.afterHoursPrice,
        ext.extTimeMs ? formatClockEt(ext.extTimeMs, locale) : formatClockEt(ms.extEndMs, locale),
      ]
    : marketOpen
    ? formatCompactUpdatedLines(updatedAt, locale)
    : [t.atClose, closeClock];

  const renderRightColumns = (item: (typeof enrichedHoldings)[number]) => {
    const rf = rowFlashes[item.holding.symbol];
    const flashCls = rf ? ` ph-tick ph-tick-${rf}` : "";
    switch (metric) {
      case "lastPrice":
        return (
          <div className="holding-right">
            <div className={`holding-primary${flashCls}`}>{formatMoney(item.last)}</div>
            <div className={`holding-secondary ${item.todayPct >= 0 ? "up" : "down"}`}>
              {formatSignedPct(item.todayPct)}
            </div>
          </div>
        );
      case "equity":
        return (
          <div className="holding-right">
            <div className={`holding-primary${flashCls}`}>{formatMoney(item.equity)}</div>
            <div className="holding-secondary">{formatCompactSignedDollar(item.todayDollar)}</div>
          </div>
        );
      case "todayReturn":
        return (
          <div className="holding-right">
            <div className={`holding-primary${flashCls} ${item.todayDollar >= 0 ? "up" : "down"}`}>
              {formatCompactSignedDollar(item.todayDollar)}
            </div>
            <div className="holding-secondary">{formatSignedPct(item.todayPct)}</div>
          </div>
        );
      case "totalReturn":
        return (
          <div className="holding-right">
            <div className={`holding-primary${flashCls} ${item.totalDollar >= 0 ? "up" : "down"}`}>
              {formatCompactSignedDollar(item.totalDollar)}
            </div>
            <div className="holding-secondary">{formatSignedPct(item.totalPct)}</div>
          </div>
        );
      case "totalPercentChange":
        return (
          <div className="holding-right">
            <div className={`holding-primary${flashCls} ${item.totalPct >= 0 ? "up" : "down"}`}>
              {formatSignedPct(item.totalPct)}
            </div>
            <div className="holding-secondary">{formatCompactSignedDollar(item.totalDollar)}</div>
          </div>
        );
      case "percentChange":
      default:
        return (
          <div className="holding-right">
            <div className={`holding-primary${flashCls} ${Math.abs(item.todayPct) < 1e-4 ? "flat" : item.todayPct > 0 ? "up" : "down"}`}>
              {Math.abs(item.todayPct) < 1e-4 ? "0.00%" : formatSignedPct(item.todayPct)}
            </div>
            <div className="holding-secondary">{formatCompactSignedDollar(item.todayDollar)}</div>
          </div>
        );
    }
  };

  return (
    <div className="page-shell">
      <header className="home-top-v2">
        <div className="top-bar-v2">
          <span className="eyebrow-v2">{t.appTitle}</span>
          <div className="top-actions-v2">
            <button
              type="button"
              className="icon-action-btn"
              data-testid="add-stock-btn"
              aria-label={t.addStockLabel}
              onClick={() => setAddOpen(true)}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
            <button
              type="button"
              className={`icon-action-btn${searchOpen || query ? " active" : ""}`}
              data-testid="search-toggle-btn"
              aria-label={t.searchLabel}
              onClick={() => {
                setSearchOpen((v) => {
                  const next = !v;
                  if (!next) setQuery("");
                  return next;
                });
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="7.5" />
                <line x1="20" y1="20" x2="16.4" y2="16.4" />
              </svg>
            </button>
            <button
              type="button"
              className="icon-action-btn"
              data-testid="theme-toggle-btn"
              aria-label={t.appearance}
              onClick={() => setThemeOpen(true)}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            </button>
            <button
              type="button"
              className="locale-capsule"
              data-testid="locale-capsule"
              onClick={() => onLocaleChange(locale === "en" ? "zh" : "en")}
              aria-label="Switch language"
            >
              <span className={locale === "en" ? "loc-on" : "loc-off"}>EN</span>
              <span className="loc-sep">/</span>
              <span className={locale === "zh" ? "loc-on" : "loc-off"}>中</span>
            </button>
          </div>
        </div>

        {(searchOpen || query) && (
          <div className="search-bar-v2">
            <div className="search-field-v2">
              <svg className="search-icon-v2" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="7.5" />
                <line x1="20" y1="20" x2="16.4" y2="16.4" />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                className="search-input-v2"
                data-testid="search-input"
                placeholder={t.searchPlaceholder}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="search-clear-v2"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                >
                  ×
                </button>
              )}
            </div>
            <button
              type="button"
              className="search-cancel-v2"
              onClick={() => {
                setQuery("");
                setSearchOpen(false);
              }}
            >
              {t.cancel}
            </button>
          </div>
        )}

        <div className="hero-block-v2">
          <div className="hero-left-v2">
            <div
              className={`big-value-v2 ph-tick-hero${heroFlash ? ` ph-tick-${heroFlash}` : ""}`}
              data-testid="headline-equity"
            >
              {hasQuotes || series ? (
                <RollingNumber value={formatMoney(displayValue)} animate={!scrubPoint} />
              ) : (
                "—"
              )}
            </div>
            <div className="change-row-v2" data-testid="headline-change">
              <span className={`change-main-v2 ${isUp ? "up" : "down"}`}>
                {changeShown && (
                  <svg className="tri-icon" viewBox="0 0 10 8" aria-hidden="true">
                    {isUp ? (
                      <path d="M5 0.5L9.5 7.5H0.5L5 0.5Z" fill="currentColor" />
                    ) : (
                      <path d="M5 7.5L0.5 0.5H9.5L5 7.5Z" fill="currentColor" />
                    )}
                  </svg>
                )}
                <span style={changeShown ? undefined : { visibility: "hidden" }}>
                  {changeShown ? `${formatSignedMoney(displayChange)} (${formatSignedPct(displayPct)})` : "\u00a0"}
                </span>
              </span>
              <span className="change-period-v2" data-testid="headline-period">
                {line1Label}
              </span>
            </div>
            {ext.showExtended && (
              <div className="change-row-v2 change-row-ext" data-testid="headline-extended">
                {preMarket1DActive && !scrubPoint ? (
                  <>
                    <span className={`change-main-v2 ${lastSessionUp ? "up" : "down"}`}>
                      <svg className="tri-icon" viewBox="0 0 10 8" aria-hidden="true">
                        {lastSessionUp ? (
                          <path d="M5 0.5L9.5 7.5H0.5L5 0.5Z" fill="currentColor" />
                        ) : (
                          <path d="M5 7.5L0.5 0.5H9.5L5 7.5Z" fill="currentColor" />
                        )}
                      </svg>
                      <span>
                        {formatSignedMoney(quoteDayChange)} ({formatSignedPct(lastSessionPct)})
                      </span>
                    </span>
                    <span className="change-period-v2">{t.lastSession}</span>
                  </>
                ) : (
                  <>
                    <span className={`change-main-v2 ${extUp ? "up" : "down"}`}>
                      <svg className="tri-icon" viewBox="0 0 10 8" aria-hidden="true">
                        {extUp ? (
                          <path d="M5 0.5L9.5 7.5H0.5L5 0.5Z" fill="currentColor" />
                        ) : (
                          <path d="M5 7.5L0.5 0.5H9.5L5 7.5Z" fill="currentColor" />
                        )}
                      </svg>
                      <span>
                        {formatSignedMoney(extChange)} ({formatSignedPct(extPct)})
                      </span>
                    </span>
                    <span className="change-period-v2">{ext.extIsPre ? t.preMarket : t.afterHours}</span>
                  </>
                )}
              </div>
            )}
            {benchmarkOverlay && !scrubPoint && (
              <div className="benchmark-summary-line" data-testid="benchmark-summary">
                <span className="benchmark-swatch" aria-hidden="true" />
                <span>
                  {benchmarkOverlay.symbol} {formatSignedPct(benchmarkOverlay.finalPct)}
                </span>
                <span className="benchmark-sep">·</span>
                <span className={Math.abs(benchmarkOverlay.deltaPct) < 0.01 ? "flat" : benchmarkOverlay.deltaPct > 0 ? "up" : "down"}>
                  {Math.abs(benchmarkOverlay.deltaPct) < 0.01
                    ? t.benchmarkTied
                    : benchmarkOverlay.deltaPct > 0
                    ? t.benchmarkBeating(formatSignedPct(benchmarkOverlay.deltaPct))
                    : t.benchmarkLagging(formatSignedPct(benchmarkOverlay.deltaPct))}
                </span>
              </div>
            )}
          </div>
          <div className="updated-compact" data-testid="updated-time">
            <div className="updated-line-with-dot">
              {marketOpen && <span className="live-indicator-dot" data-testid="live-indicator-dot" aria-hidden="true" />}
              <span>{updatedLine1}</span>
            </div>
            <div>{updatedLine2}</div>
          </div>
        </div>

        {isFallback && (
          <div className="fallback-banner" role="status">
            {t.fallbackNotice}
          </div>
        )}

        {range === "1W" && !dailyCloses && weekMissing && (
          <div className="fallback-banner" role="status" data-testid="week-missing-note">
            {t.weekMissingNotice}
          </div>
        )}

        {series?.staleGap && series.historyAsOf && (
          <div className="fallback-banner" role="status" data-testid="stale-history-note">
            {t.staleHistoryNotice(formatEtTimestamp(series.historyAsOf, "1D", locale))}
          </div>
        )}
      </header>

      <LimitFillBanner fills={limitFills} locale={locale} />

      <section className="chart-section-v2">
        <InteractiveChart
          series={series}
          range={range}
          locale={locale}
          loading={rangeLoading}
          compact
          showLiveDot={(marketOpen && ms.phase === "regular") || preMarket1DActive}
          benchmark={benchmarkOverlay}
          onScrub={setScrubPoint}
        />

        {onBenchmarkChange && (
          <div className="benchmark-bar" role="group" aria-label="Benchmark comparison" data-testid="benchmark-bar">
            {(["none", "SPY", "QQQ"] as BenchmarkPref[]).map((opt) => (
              <button
                key={opt}
                type="button"
                data-benchmark-btn={opt}
                aria-pressed={benchmark === opt}
                className={`benchmark-pill${benchmark === opt ? " active" : ""}`}
                onClick={() => onBenchmarkChange(opt)}
              >
                {opt === "none" ? t.benchmarkNone : opt}
              </button>
            ))}
          </div>
        )}

        <RangeTabs
          range={range}
          onChange={onRangeChange}
          variant="home"
          ariaLabel="Chart range"
        />
      </section>

      {movers.gainer && movers.loser && movers.drag && (
        <section className="movers-strip-v2" aria-label="Today's movers">
          <button
            type="button"
            className="mover-cell"
            data-testid="mover-gainer"
            onClick={() => { try { sessionStorage.setItem("ph_home_scroll_y", String(window.scrollY)); } catch {} navigate(`/stock/${movers.gainer!.holding.symbol}`); }}
          >
            <div className="mover-cell-lbl">{t.topGainer}</div>
            <div className="mover-cell-val">
              <span className="mover-cell-sym">{movers.gainer.holding.symbol}</span>
              <span className={`mover-cell-num ${movers.gainer.todayPct >= 0 ? "up" : "down"}`}>
                {formatSignedPct(movers.gainer.todayPct)}
              </span>
            </div>
          </button>

          <button
            type="button"
            className="mover-cell"
            data-testid="mover-loser"
            onClick={() => { try { sessionStorage.setItem("ph_home_scroll_y", String(window.scrollY)); } catch {} navigate(`/stock/${movers.loser!.holding.symbol}`); }}
          >
            <div className="mover-cell-lbl">{t.topLoser}</div>
            <div className="mover-cell-val">
              <span className="mover-cell-sym">{movers.loser.holding.symbol}</span>
              <span className={`mover-cell-num ${movers.loser.todayPct >= 0 ? "up" : "down"}`}>
                {formatSignedPct(movers.loser.todayPct)}
              </span>
            </div>
          </button>

          <button
            type="button"
            className="mover-cell"
            data-testid="mover-drag"
            onClick={() => { try { sessionStorage.setItem("ph_home_scroll_y", String(window.scrollY)); } catch {} navigate(`/stock/${movers.drag!.holding.symbol}`); }}
          >
            <div className="mover-cell-lbl">{t.biggestDrag}</div>
            <div className="mover-cell-val">
              <span className="mover-cell-sym">{movers.drag.holding.symbol}</span>
              <span className={`mover-cell-num ${movers.drag.todayDollar >= 0 ? "up" : "down"}`}>
                {formatCompactSignedDollar(movers.drag.todayDollar)}
              </span>
            </div>
          </button>
        </section>
      )}

      <ConcentrationCard holdings={enrichedHoldings} locale={locale} />

      <section className="positions-section-v2" ref={positionsRef}>
        <div className="section-head-v2">
          <div className="section-title-wrap-v2">
            <h2 className="section-title-v2">
              {t.stocksAndEtfs} · {sortedHoldings.length}
            </h2>
            {limitOrders.length > 0 && (
              <button
                type="button"
                className="limit-pill"
                onClick={() => setOrdersOpen(true)}
                data-testid="limit-orders-pill"
              >
                {t.limitOrdersPill(limitOrders.length)}
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
            )}
          </div>
          <button
            type="button"
            className="sort-caption-btn"
            data-testid="display-sheet-btn"
            onClick={() => setDisplayOpen(true)}
          >
            {t.metricLabels[metric]} ▾
          </button>
        </div>

        <div className="holdings-list-v2">
          {sortedHoldings.length === 0 ? (
            <p className="empty-state">{t.noMatches}</p>
          ) : (
            sortedHoldings.map((item) => {
              const symBars = bars1D[item.holding.symbol] || [];
              return (
                <button
                  key={item.holding.symbol}
                  type="button"
                  className="holding-row-v2"
                  data-holding-row={item.holding.symbol}
                  onClick={() => { try { sessionStorage.setItem("ph_home_scroll_y", String(window.scrollY)); } catch {} navigate(`/stock/${item.holding.symbol}`); }}
                >
                  <div className="holding-left-v2">
                    <div className="holding-sym-v2">{item.holding.symbol}</div>
                    <div className="holding-meta-v2">
                      {metric === "equity"
                        ? `${t.sharesWithUnit(formatShares(item.holding.quantity))} · ${formatWeight(item.weightPct, 1)}`
                        : `${formatMoney(item.equity)} · ${formatWeight(item.weightPct, 1)}`}
                    </div>
                  </div>
                  <div className="holding-spark-v2">
                    <Sparkline quote={item.quote} bars={symBars} />
                  </div>
                  {renderRightColumns(item)}
                </button>
              );
            })
          )}
        </div>
      </section>

      <DisplaySheet
        open={displayOpen}
        locale={locale}
        metric={metric}
        onSelect={onMetricChange}
        onClose={() => setDisplayOpen(false)}
      />
      <AddStockSheet
        open={addOpen}
        locale={locale}
        heldSymbols={new Set(positions.map((p) => p.symbol))}
        onAdd={(symbol, shares, avgCost, name) => onAddStock?.(symbol, shares, avgCost, name)}
        onPlaceLimit={onPlaceLimit}
        onClose={() => setAddOpen(false)}
      />
      <LimitOrdersSheet
        open={ordersOpen && limitOrders.length > 0}
        locale={locale}
        orders={limitOrders}
        heldSymbols={new Set(positions.map((p) => p.symbol))}
        prices={limitPrices}
        onCancel={(id) => onCancelLimit?.(id)}
        onClose={() => setOrdersOpen(false)}
      />
      <ThemeSheet
        open={themeOpen}
        locale={locale}
        theme={theme}
        onThemeChange={onThemeChange}
        onClose={() => setThemeOpen(false)}
      />
    </div>
  );
};
