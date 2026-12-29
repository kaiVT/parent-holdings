import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import type { Locale, MetricKey, RangeKey } from "./data/i18n";
import {
  applyOverlay,
  loadBenchmark,
  loadLimitFills,
  loadLimitOrders,
  loadLocale,
  loadMetric,
  loadOverlay,
  loadTheme,
  resolveTheme,
  saveBenchmark,
  saveLimitFills,
  saveLimitOrders,
  saveLocale,
  saveMetric,
  saveOverlay,
  saveTheme,
  type BenchmarkPref,
  type LimitFill,
  type LimitOrder,
  type PositionOverlayMap,
  type ThemePref,
} from "./lib/storage";
import { fetchLiveQuotes, fetchLowHistory, fillPrice, immediatePrice, parseQuoteTime, validInput, type LiveQuoteLite } from "./lib/limitOrders";
import { LimitPricingContext } from "./components/LimitControls";
import {
  fetchDailyCloses,
  fetchPortfolioBars,
  fetchQuotes,
  fetchSymbolBars,
  getFallbackSymbolBars,
  stripExtended,
  getFallbackPortfolioBars,
  peekFallbackPortfolioBars,
  preloadFallbackHistory,
  rangeToCnbcKey,
  type CnbcChartKey,
  type PriceBar,
  type Quote,
  type SymbolLookup,
} from "./lib/market";
import { weekSession } from "./lib/chartMath";
import { BASE_HOLDINGS } from "./data/holdings";

import { barsMatchSession, expectedSessionDate } from "./lib/session";
import { HomePage } from "./pages/HomePage";
import { StockDetailPage } from "./pages/StockDetailPage";

const BASE_SYMBOLS = new Set(BASE_HOLDINGS.map((h) => h.symbol));

/** A stalled history request must not prevent checks against live quotes. */
function deadline<T>(promise: Promise<T>, ms = 10_000): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      () => {
        window.clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

export const App: React.FC = () => {
  const [locale, setLocale] = useState<Locale>(() => loadLocale());
  const [metric, setMetric] = useState<MetricKey>(() => loadMetric());
  const [theme, setTheme] = useState<ThemePref>(() => loadTheme());
  const [benchmark, setBenchmark] = useState<BenchmarkPref>(() => loadBenchmark());
  const [benchExtraBars, setBenchExtraBars] = useState<Record<string, PriceBar[]>>({});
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

  const marketRef = useRef({ quotes, isFallback });
  marketRef.current = { quotes, isFallback };
  const [quoteRefresh, setQuoteRefresh] = useState(0);

  const priceAtPlacement = useCallback((symbol: string, lookup?: SymbolLookup): number | null => {
    const market = marketRef.current;
    if (market.isFallback || quoteFallback.current || !liveQuotesSeen.current) return null;
    if (lookup) return immediatePrice(lookup, market.quotes);
    const q = market.quotes[symbol];
    return q && !q.noLastTrade ? immediatePrice(q, market.quotes) : null;
  }, []);

  const recordLimitFills = useCallback((filled: Array<{ order: LimitOrder; price: number }>) => {
    const done = new Set(filled.map((f) => f.order.id));
    const remaining = ordersRef.current.filter((o) => !done.has(o.id));
    let overlayNext = loadOverlay();
    const notices: LimitFill[] = [];
    const positionsNow = applyOverlay(overlayNext);
    const sorted = [...filled].sort((a, b) => a.order.placedAt - b.order.placedAt);
    for (const { order: o, price } of sorted) {
      const existing = positionsNow.find((p) => p.symbol === o.symbol);
      const prevEntry = overlayNext[o.symbol];
      let quantity: number;
      let averagePrice: number;
      if (existing) {
        quantity = existing.quantity + o.shares;
        averagePrice = (existing.quantity * existing.averagePrice + o.shares * price) / quantity;
      } else {
        quantity = o.shares;
        averagePrice = price;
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
        price,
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
  }, []);

  const placeLimitOrder = useCallback(
    (symbol: string, targetPrice: number, shares: number, name?: string, lookup?: SymbolLookup) => {
      if (!validInput(targetPrice) || !validInput(shares)) return;
      const order: LimitOrder = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        symbol,
        targetPrice,
        shares,
        placedAt: Date.now(),
        ...(name ? { name } : {}),
      };
      const currentPrice = priceAtPlacement(symbol, lookup);
      if (currentPrice !== null && currentPrice <= order.targetPrice) {
        recordLimitFills([{ order, price: currentPrice }]);
        return;
      }
      const next = [...ordersRef.current, order];
      saveLimitOrders(next);
      ordersRef.current = next;
      setOrders(next);
    },
    [priceAtPlacement, recordLimitFills]
  );

  const cancelLimitOrder = useCallback((id: string) => {
    const next = ordersRef.current.filter((o) => o.id !== id);
    saveLimitOrders(next);
    ordersRef.current = next;
    setOrders(next);
  }, []);

  // Check every pending order when the app opens and on each live quote refresh.
  const ordersKey = orders.map((o) => o.id).join(",");
  useEffect(() => {
    if (!ordersKey || isFallback || quoteFallback.current || Object.keys(quotes).length === 0) return;
    let cancelled = false;
    (async () => {
      const pending = ordersRef.current;
      const symbols = Array.from(new Set(pending.map((o) => o.symbol)));
      const held = new Set(activeSymbols);
      const outside = symbols.filter((sym) => !held.has(sym) || !quotes[sym]);
      const extraPromise = outside.length ? deadline(fetchLiveQuotes(outside)) : Promise.resolve({} as Record<string, LiveQuoteLite>);
      const historyPromise = Promise.all(
        symbols.map(async (sym) => {
          const earliest = Math.min(...pending.filter((o) => o.symbol === sym).map((o) => o.placedAt));
          return [sym, await deadline(fetchLowHistory(sym, earliest))] as const;
        })
      );
      const [extra, historyEntries] = await Promise.all([extraPromise, historyPromise]);
      if (cancelled || quoteFallback.current) return;
      const histories = new Map(historyEntries);
      if (extra) {
        setOrderQuotes((prev) => {
          const next = { ...prev };
          for (const [sym, q] of Object.entries(extra)) next[sym] = q;
          return next;
        });
      }
      // Re-read: an order cancelled while history loaded must not fill.
      const filled: Array<{ order: LimitOrder; price: number }> = [];
      for (const o of ordersRef.current) {
        const heldQuote = quotes[o.symbol];
        const live: LiveQuoteLite | null = heldQuote
          ? heldQuote.noLastTrade
            ? null
            : {
                last: heldQuote.last,
                lastTimeMs: parseQuoteTime(heldQuote.lastTime),
                dayLow: heldQuote.dayLow,
                dayOpen: heldQuote.dayOpen,
              }
          : extra?.[o.symbol] || null;
        // History for a symbol is loaded from its earliest order; per-order filtering happens inside.
        const price = fillPrice(o, histories.get(o.symbol) || null, live);
        if (price !== null) filled.push({ order: o, price });
      }
      if (filled.length) recordLimitFills(filled);
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ordersKey stands for the pending orders
  }, [ordersKey, quotes, isFallback, activeSymbols, quoteRefresh, recordLimitFills]);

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
            setQuoteRefresh((n) => n + 1);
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

  const handleBenchmarkChange = useCallback((next: BenchmarkPref) => {
    setBenchmark(next);
    saveBenchmark(next);
  }, []);

  const benchCacheKey = benchmark === "none" ? "" : `${neededKey}:${benchmark}`;
  const existingBenchBars =
    benchmark === "none"
      ? undefined
      : barsForRange?.[benchmark] || fallbackByKey[neededKey]?.[benchmark] || benchExtraBars[benchCacheKey];

  useEffect(() => {
    if (benchmark === "none" || existingBenchBars) return;
    let cancelled = false;
    getFallbackSymbolBars(benchmark, neededKey).then((fb) => {
      if (!cancelled && fb.length > 0) {
        setBenchExtraBars((prev) => (prev[benchCacheKey] ? prev : { ...prev, [benchCacheKey]: fb }));
      }
    });
    fetchSymbolBars(benchmark, neededKey)
      .then((res) => {
        if (!cancelled && res.bars.length > 0) {
          setBenchExtraBars((prev) => ({ ...prev, [benchCacheKey]: res.bars }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [benchmark, neededKey, benchCacheKey, existingBenchBars]);

  const benchmarkQuote = benchmark === "none" ? undefined : quotes[benchmark];

  return (
    <BrowserRouter basename="/parent-holdings">
      <LimitPricingContext.Provider value={priceAtPlacement}>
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
              benchmark={benchmark}
              onBenchmarkChange={handleBenchmarkChange}
              benchmarkBars={existingBenchBars}
              benchmarkQuote={benchmarkQuote}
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
      </LimitPricingContext.Provider>
    </BrowserRouter>
  );
};
