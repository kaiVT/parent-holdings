import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import type { Locale, MetricKey, RangeKey } from "./data/i18n";
import {
  applyOverlay,
  loadLimitFills,
  loadLimitOrders,
  loadLocale,
  loadMetric,
  loadOverlay,
  loadTheme,
  resolveTheme,
  saveLimitFills,
  saveLimitOrders,
  saveLocale,
  saveMetric,
  saveOverlay,
  saveTheme,
  type LimitFill,
  type LimitOrder,
  type PositionOverlayMap,
  type ThemePref,
} from "./lib/storage";
import { fetchLiveQuotes, fetchLowHistory, parseQuoteTime, shouldFill, type LiveQuoteLite } from "./lib/limitOrders";
import {
  fetchDailyCloses,
  fetchPortfolioBars,
  fetchQuotes,
  stripExtended,
  getFallbackPortfolioBars,
  peekFallbackPortfolioBars,
  preloadFallbackHistory,
  rangeToCnbcKey,
  type CnbcChartKey,
  type PriceBar,
  type Quote,
} from "./lib/market";
import { weekSession } from "./lib/chartMath";
import { BASE_HOLDINGS } from "./data/holdings";

import { barsMatchSession, expectedSessionDate } from "./lib/session";
import { HomePage } from "./pages/HomePage";
import { StockDetailPage } from "./pages/StockDetailPage";

const BASE_SYMBOLS = new Set(BASE_HOLDINGS.map((h) => h.symbol));

export const App: React.FC = () => {
  const [locale, setLocale] = useState<Locale>(() => loadLocale());
  const [metric, setMetric] = useState<MetricKey>(() => loadMetric());
  const [theme, setTheme] = useState<ThemePref>(() => loadTheme());
  const [overlay, setOverlay] = useState<PositionOverlayMap>(() => loadOverlay());
  const [range, setRange] = useState<RangeKey>("1D");
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [barsByKey, setBarsByKey] = useState<
    Partial<Record<CnbcChartKey, Record<string, PriceBar[]>>>
  >({});
  const [fallbackByKey, setFallbackByKey] = useState<
    Partial<Record<CnbcChartKey, Record<string, PriceBar[]>>>
  >({});
  const [dailyCloses, setDailyCloses] = useState<{ key: string; bars: Record<string, PriceBar[]> } | null>(null);
  const [weekMissing, setWeekMissing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number>(() => Date.now());
  const [isFallback, setIsFallback] = useState(false);
  const liveQuotesSeen = useRef(false);
  const quoteFallback = useRef(false);
  const [focusTarget, setFocusTarget] = useState<"positions" | "search" | null>(null);
  const [orders, setOrders] = useState<LimitOrder[]>(() => loadLimitOrders());
  const [fills, setFills] = useState<LimitFill[]>(() => loadLimitFills());
  const [orderQuotes, setOrderQuotes] = useState<Record<string, LiveQuoteLite>>({});
  const ordersRef = useRef(orders);
  ordersRef.current = orders;

  const positions = useMemo(() => applyOverlay(overlay), [overlay]);
  const activeSymbols = useMemo(() => positions.map((p) => p.symbol), [positions]);

  const placeLimitOrder = useCallback((symbol: string, targetPrice: number, shares: number, name?: string) => {
    if (!(targetPrice > 0) || !(shares > 0)) return;
    setOrders((prev) => {
      const next = [
        ...prev,
        {
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          symbol,
          targetPrice,
          shares,
          placedAt: Date.now(),
          ...(name ? { name } : {}),
        },
      ];
      saveLimitOrders(next);
      return next;
    });
  }, []);

  const cancelLimitOrder = useCallback((id: string) => {
    setOrders((prev) => {
      const next = prev.filter((o) => o.id !== id);
      saveLimitOrders(next);
      return next;
    });
  }, []);

  // Check pending limit orders whenever live quotes arrive (app open and each refresh).
  const ordersKey = orders.map((o) => o.id).join(",");
  useEffect(() => {
    if (!ordersKey || isFallback || Object.keys(quotes).length === 0) return;
    let cancelled = false;
    (async () => {
      const pending = ordersRef.current;
      const symbols = Array.from(new Set(pending.map((o) => o.symbol)));
      const held = new Set(activeSymbols);
      const outside = symbols.filter((sym) => !held.has(sym) || !quotes[sym]);
      const extra = outside.length ? await fetchLiveQuotes(outside) : {};
      if (cancelled) return;
      if (extra) {
        setOrderQuotes((prev) => {
          const next = { ...prev };
          for (const [sym, q] of Object.entries(extra)) next[sym] = q;
          return next;
        });
      }
      const histories = new Map<string, Awaited<ReturnType<typeof fetchLowHistory>>>();
      for (const sym of symbols) {
        const earliest = Math.min(...pending.filter((o) => o.symbol === sym).map((o) => o.placedAt));
        histories.set(sym, await fetchLowHistory(sym, earliest));
        if (cancelled) return;
      }
      if (cancelled) return;
      // Re-read: an order cancelled while history loaded must not fill.
      const current = ordersRef.current;
      const filled: LimitOrder[] = [];
      for (const o of current) {
        const heldQuote = quotes[o.symbol];
        const live: LiveQuoteLite | null = heldQuote
          ? { last: heldQuote.last, lastTimeMs: parseQuoteTime(heldQuote.lastTime), dayLow: heldQuote.dayLow }
          : extra?.[o.symbol] || null;
        // History for a symbol is loaded from its earliest order; per-order filtering happens inside.
        if (shouldFill(o, histories.get(o.symbol) || null, live)) filled.push(o);
      }
      if (!filled.length) return;
      const filledIds = new Set(filled.map((o) => o.id));
      const remaining = current.filter((o) => !filledIds.has(o.id));
      let overlayNext = loadOverlay();
      const notices: LimitFill[] = [];
      const positionsNow = applyOverlay(overlayNext);
      for (const o of filled.sort((a, b) => a.placedAt - b.placedAt)) {
        const existing = positionsNow.find((p) => p.symbol === o.symbol);
        const prevEntry = overlayNext[o.symbol];
        let quantity: number;
        let averagePrice: number;
        if (existing) {
          quantity = existing.quantity + o.shares;
          averagePrice = (existing.quantity * existing.averagePrice + o.shares * o.targetPrice) / quantity;
        } else {
          quantity = o.shares;
          averagePrice = o.targetPrice;
        }
        const isBase = BASE_SYMBOLS.has(o.symbol);
        overlayNext = {
          ...overlayNext,
          [o.symbol]: isBase
            ? { ...(prevEntry || {}), quantity, averagePrice, removed: false }
            : {
                ...(prevEntry || {}),
                quantity,
                averagePrice,
                removed: false,
                added: true,
                name: prevEntry?.name || o.name || o.symbol,
              },
        };
        if (existing) {
          existing.quantity = quantity;
          existing.averagePrice = averagePrice;
        } else {
          positionsNow.push({
            symbol: o.symbol,
            name: o.name || o.symbol,
            plainEn: o.name || o.symbol,
            plainZh: o.name || o.symbol,
            sleeve: "companies",
            quantity,
            averagePrice,
          });
        }
        notices.push({
          id: o.id,
          symbol: o.symbol,
          shares: o.shares,
          price: o.targetPrice,
          quantity,
          averagePrice,
          filledAt: Date.now(),
        });
      }
      saveOverlay(overlayNext);
      saveLimitOrders(remaining);
      const nextFills = [...loadLimitFills(), ...notices];
      saveLimitFills(nextFills);
      ordersRef.current = remaining;
      setOverlay(overlayNext);
      setOrders(remaining);
      setFills(nextFills);
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ordersKey stands for the pending orders
  }, [ordersKey, quotes, isFallback, activeSymbols]);

  // A fill notice is shown once: it is cleared from storage as soon as it is displayed.
  useEffect(() => {
    if (!fills.length) return;
    saveLimitFills([]);
    const timer = window.setTimeout(() => setFills([]), 8000);
    return () => window.clearTimeout(timer);
  }, [fills]);

  const limitPrices = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [sym, q] of Object.entries(orderQuotes)) out[sym] = q.last;
    for (const [sym, q] of Object.entries(quotes)) if (q.last > 0) out[sym] = q.last;
    return out;
  }, [quotes, orderQuotes]);

  const handleLocaleChange = useCallback((loc: Locale) => {
    setLocale(loc);
    saveLocale(loc);
  }, []);

  const handleMetricChange = useCallback((m: MetricKey) => {
    setMetric(m);
    saveMetric(m);
  }, []);

  const handleThemeChange = useCallback((next: ThemePref) => {
    setTheme(next);
    saveTheme(next);
  }, []);

  useEffect(() => {
    const apply = () => {
      document.documentElement.setAttribute("data-theme", resolveTheme(theme));
    };
    apply();
    if (theme !== "system" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);

  const handleUpdatePosition = useCallback(
    (symbol: string, nextQty: number, nextAvg: number) => {
      setOverlay((prev) => {
        // Keep the added/name markers so an added symbol stays known to the overlay.
        const prevEntry = prev[symbol] || {};
        const next: PositionOverlayMap = {
          ...prev,
          [symbol]:
            nextQty <= 1e-8
              ? { ...prevEntry, quantity: 0, averagePrice: 0, removed: true }
              : { ...prevEntry, quantity: nextQty, averagePrice: nextAvg, removed: false },
        };
        saveOverlay(next);
        return next;
      });
    },
    []
  );

  const handleAddStock = useCallback(
    (symbol: string, quantity: number, averagePrice: number, name: string) => {
      setOverlay((prev) => {
        const isBase = BASE_SYMBOLS.has(symbol);
        const next: PositionOverlayMap = {
          ...prev,
          [symbol]: isBase
            ? { quantity, averagePrice, removed: false }
            : { quantity, averagePrice, removed: false, added: true, name: name || symbol },
        };
        saveOverlay(next);
        return next;
      });
    },
    []
  );

  // Initial + periodic live quote refresh (every 60s)
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetchQuotes(activeSymbols);
        if (!cancelled) {
          if (res.isFallback) {
            // Live quotes failed: drop every extended price. Keep the closes already loaded live
            // instead of replacing them with the older snapshot.
            if (liveQuotesSeen.current) setQuotes((prev) => stripExtended(prev));
            else setQuotes(stripExtended(res.quotes));
            quoteFallback.current = true;
            setIsFallback(true);
          } else {
            liveQuotesSeen.current = true;
            quoteFallback.current = false;
            setQuotes(res.quotes);
            setUpdatedAt(res.fetchedAt);
            setIsFallback(false);
          }
        }
      } catch {}
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeSymbols]);

  // Preload same-origin fallback history so 1W–5Y can paint instantly.
  useEffect(() => {
    let cancelled = false;
    preloadFallbackHistory().then(() => {
      if (cancelled) return;
      const keys: CnbcChartKey[] = ["1D", "5D", "1Y", "5Y"];
      const next: Partial<Record<CnbcChartKey, Record<string, PriceBar[]>>> = {};
      for (const key of keys) {
        const bars = peekFallbackPortfolioBars(activeSymbols, key);
        if (bars) next[key] = bars;
      }
      setFallbackByKey(next);
    });
    return () => {
      cancelled = true;
    };
  }, [activeSymbols]);

  // Load 1D bars and keep refreshing them so the intraday curve stays current.
  // Quotes refresh every 60s; history must refresh too, otherwise the live dot
  // is bridged back to a stale last bar.
  // #9: only live bars are kept here, per symbol. A failed symbol never gets fallback bars mixed in;
  // it keeps its last live bars (checked against the session date when drawn) and is retried sooner.
  const [live1D, setLive1D] = useState<Record<string, PriceBar[]>>({});
  const live1DRef = useRef<Record<string, PriceBar[]>>({});
  const retry1D = useRef<number | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    const load = (symbols: string[], forceRefresh: boolean) => {
      // Each symbol's bars are used as soon as they arrive, so one slow or failing symbol does not hold
      // back the other rows' sparklines.
      fetchPortfolioBars(symbols, "1D", forceRefresh, (sym, bars, isFallback) => {
          if (cancelled || isFallback || bars.length === 0) return;
          const next = { ...live1DRef.current, [sym]: bars };
          live1DRef.current = next;
          setLive1D(next);
        })
        .then((res) => {
          if (cancelled) return;
          const failed = new Set(res.fallbackSymbols);
          if (res.fallbackCount === 0 && !quoteFallback.current) setIsFallback(false);
          window.clearTimeout(retry1D.current);
          if (failed.size > 0) {
            const again = symbols.filter((sym) => failed.has(sym));
            retry1D.current = window.setTimeout(() => load(again, true), 10_000);
          }
        })
        .catch(() => {});
    };
    load(activeSymbols, false);
    const timer = window.setInterval(() => load(activeSymbols, true), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(retry1D.current);
    };
  }, [activeSymbols]);

  // Official daily closes for the 1W baseline. Reloads only when a new session starts.
  const week = useMemo(() => (Object.keys(quotes).length > 0 ? weekSession(quotes) : null), [quotes]);
  const weekKey = week ? `${week.before}|${week.back}` : null;
  useEffect(() => {
    if (!week || !weekKey) return;
    let cancelled = false;
    let retry: number | undefined;
    const load = () => {
      fetchDailyCloses(activeSymbols, week)
        .catch(() => null)
        .then((res) => {
          if (cancelled) return;
          setWeekMissing(!res?.complete);
          if (res?.complete) setDailyCloses({ key: weekKey, bars: res.bars });
          else retry = window.setTimeout(load, 30_000);
        });
    };
    load();
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- weekKey is the value of week
  }, [weekKey, activeSymbols]);
  // Until every close is in, 1W shows its loading state rather than a number that would change.
  const weekCloses = dailyCloses && dailyCloses.key === weekKey ? dailyCloses.bars : null;

  // Load selected range's CNBC key on demand (cached per key). Fallback paints first.
  const neededKey = rangeToCnbcKey(range);
  const hasLiveKey = Boolean(barsByKey[neededKey]);

  useEffect(() => {
    if (fallbackByKey[neededKey]) return;
    let cancelled = false;
    getFallbackPortfolioBars(activeSymbols, neededKey).then((bars) => {
      if (!cancelled && bars) {
        setFallbackByKey((prev) => (prev[neededKey] ? prev : { ...prev, [neededKey]: bars }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [neededKey, activeSymbols, fallbackByKey]);

  useEffect(() => {
    if (neededKey === "1D") return;
    let cancelled = false;
    const load = (forceRefresh: boolean) => {
      fetchPortfolioBars(activeSymbols, range, forceRefresh)
        .then((res) => {
          if (cancelled) return;
          setBarsByKey((prev) => {
            if (res.fallbackCount > 0 && prev[neededKey]) return prev;
            return { ...prev, [neededKey]: res.barsBySymbol };
          });
          /* chart fallback is surfaced by the stale-history note, not the quote banner */
        })
        .catch(() => {});
    };
    if (!hasLiveKey) load(false);
    const timer = window.setInterval(() => load(true), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [neededKey, hasLiveKey, activeSymbols, range]);

  // #9: per symbol, live bars of the session that should be shown now; otherwise fallback bars only if
  // they are from that same session. Anything older is left out.
  const expected1D = expectedSessionDate(quotes);
  const fallback1D = fallbackByKey["1D"];
  const bars1D: Record<string, PriceBar[]> = {};
  let complete1D = true;
  for (const sym of activeSymbols) {
    const live = live1D[sym];
    if (barsMatchSession(live, expected1D)) bars1D[sym] = live!;
    else if (barsMatchSession(fallback1D?.[sym], expected1D)) bars1D[sym] = fallback1D![sym];
    else complete1D = false;
  }
  // The total curve is only drawn when every holding has bars of that session.
  const chart1D: Record<string, PriceBar[]> | null = complete1D ? bars1D : null;
  const barsForRange =
    neededKey === "1D" ? chart1D : barsByKey[neededKey] || fallbackByKey[neededKey] || null;
  const rangeLoading = !barsForRange;

  return (
    <BrowserRouter basename="/parent-holdings">
      <Routes>
        <Route
          path="/"
          element={
            <HomePage
              positions={positions}
              quotes={quotes}
              bars1D={bars1D}
              barsForRange={barsForRange}
              range={range}
              onRangeChange={setRange}
              dailyCloses={weekCloses}
              weekMissing={weekMissing}
              rangeLoading={rangeLoading}
              locale={locale}
              onLocaleChange={handleLocaleChange}
              metric={metric}
              onMetricChange={handleMetricChange}
              theme={theme}
              onThemeChange={handleThemeChange}
              updatedAt={updatedAt}
              isFallback={isFallback}
              focusTarget={focusTarget}
              onClearFocusTarget={() => setFocusTarget(null)}
              onAddStock={handleAddStock}
              limitOrders={orders}
              limitFills={fills}
              limitPrices={limitPrices}
              onPlaceLimit={placeLimitOrder}
              onCancelLimit={cancelLimitOrder}
            />
          }
        />
        <Route
          path="/stock/:symbol"
          element={
            <StockDetailPage
              positions={positions}
              quotes={quotes}
              dailyCloses={weekCloses}
              weekMissing={weekMissing}
              bars1D={bars1D}
              isFallback={isFallback}
              locale={locale}
              onLocaleChange={handleLocaleChange}
              theme={theme}
              onThemeChange={handleThemeChange}
              onUpdatePosition={handleUpdatePosition}
              limitOrders={orders}
              limitFills={fills}
              onPlaceLimit={placeLimitOrder}
              onCancelLimit={cancelLimitOrder}
              onNavigateWithFocus={(target) => setFocusTarget(target)}
            />
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
};
