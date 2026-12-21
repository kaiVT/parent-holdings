import React, { useCallback, useEffect, useMemo, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import type { Locale, MetricKey, RangeKey } from "./data/i18n";
import {
  applyOverlay,
  loadLocale,
  loadMetric,
  loadOverlay,
  saveLocale,
  saveMetric,
  saveOverlay,
  type PositionOverlayMap,
} from "./lib/storage";
import {
  fetchPortfolioBars,
  fetchQuotes,
  getFallbackPortfolioBars,
  peekFallbackPortfolioBars,
  preloadFallbackHistory,
  rangeToCnbcKey,
  type CnbcChartKey,
  type PriceBar,
  type Quote,
} from "./lib/market";
import { HomePage } from "./pages/HomePage";
import { StockDetailPage } from "./pages/StockDetailPage";

export const App: React.FC = () => {
  const [locale, setLocale] = useState<Locale>(() => loadLocale());
  const [metric, setMetric] = useState<MetricKey>(() => loadMetric());
  const [overlay, setOverlay] = useState<PositionOverlayMap>(() => loadOverlay());
  const [range, setRange] = useState<RangeKey>("1D");
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [barsByKey, setBarsByKey] = useState<
    Partial<Record<CnbcChartKey, Record<string, PriceBar[]>>>
  >({});
  const [fallbackByKey, setFallbackByKey] = useState<
    Partial<Record<CnbcChartKey, Record<string, PriceBar[]>>>
  >({});
  const [updatedAt, setUpdatedAt] = useState<number>(() => Date.now());
  const [isFallback, setIsFallback] = useState(false);
  const [focusTarget, setFocusTarget] = useState<"positions" | "search" | null>(null);

  const positions = useMemo(() => applyOverlay(overlay), [overlay]);
  const activeSymbols = useMemo(() => positions.map((p) => p.symbol), [positions]);

  const handleLocaleChange = useCallback((loc: Locale) => {
    setLocale(loc);
    saveLocale(loc);
  }, []);

  const handleMetricChange = useCallback((m: MetricKey) => {
    setMetric(m);
    saveMetric(m);
  }, []);

  const handleUpdatePosition = useCallback(
    (symbol: string, nextQty: number, nextAvg: number) => {
      setOverlay((prev) => {
        const next: PositionOverlayMap = {
          ...prev,
          [symbol]:
            nextQty <= 1e-8
              ? { quantity: 0, averagePrice: 0, removed: true }
              : { quantity: nextQty, averagePrice: nextAvg },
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
          setQuotes(res.quotes);
          setUpdatedAt(res.fetchedAt);
          setIsFallback(res.isFallback);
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

  // Always load 1D bars for home sparklines and 1D portfolio chart
  useEffect(() => {
    let cancelled = false;
    fetchPortfolioBars(activeSymbols, "1D")
      .then((res) => {
        if (!cancelled) {
          setBarsByKey((prev) => ({ ...prev, "1D": res.barsBySymbol }));
          if (res.isFallback) setIsFallback(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeSymbols]);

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
    if (neededKey === "1D" || hasLiveKey) return;
    let cancelled = false;
    fetchPortfolioBars(activeSymbols, range)
      .then((res) => {
        if (!cancelled) {
          setBarsByKey((prev) => ({ ...prev, [neededKey]: res.barsBySymbol }));
          if (res.isFallback) setIsFallback(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [neededKey, hasLiveKey, activeSymbols, range]);

  const bars1D = barsByKey["1D"] || fallbackByKey["1D"] || {};
  const barsForRange = barsByKey[neededKey] || fallbackByKey[neededKey] || null;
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
              rangeLoading={rangeLoading}
              locale={locale}
              onLocaleChange={handleLocaleChange}
              metric={metric}
              onMetricChange={handleMetricChange}
              updatedAt={updatedAt}
              isFallback={isFallback}
              focusTarget={focusTarget}
              onClearFocusTarget={() => setFocusTarget(null)}
            />
          }
        />
        <Route
          path="/stock/:symbol"
          element={
            <StockDetailPage
              positions={positions}
              quotes={quotes}
              locale={locale}
              onLocaleChange={handleLocaleChange}
              onUpdatePosition={handleUpdatePosition}
              onNavigateWithFocus={(target) => setFocusTarget(target)}
            />
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
};
