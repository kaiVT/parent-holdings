import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import type { Locale, MetricKey, RangeKey } from "./data/i18n";
import {
  applyOverlay,
  loadLocale,
  loadMetric,
  loadOverlay,
  loadTheme,
  resolveTheme,
  saveLocale,
  saveMetric,
  saveOverlay,
  saveTheme,
  type PositionOverlayMap,
  type ThemePref,
} from "./lib/storage";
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
import { HomePage } from "./pages/HomePage";
import { StockDetailPage } from "./pages/StockDetailPage";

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
  useEffect(() => {
    let cancelled = false;
    const load = (forceRefresh: boolean) => {
      fetchPortfolioBars(activeSymbols, "1D", forceRefresh)
        .then((res) => {
          if (cancelled) return;
          setBarsByKey((prev) => {
            // If this refresh fell back but we already have live 1D bars, keep the live ones.
            if (res.fallbackCount > 0 && prev["1D"] && res.fallbackCount < activeSymbols.length) {
              const merged: Record<string, PriceBar[]> = { ...prev["1D"] };
              for (const sym of activeSymbols) {
                const incoming = res.barsBySymbol[sym] || [];
                const existing = prev["1D"]?.[sym] || [];
                const incomingLast = incoming[incoming.length - 1]?.t ?? 0;
                const existingLast = existing[existing.length - 1]?.t ?? 0;
                merged[sym] = incomingLast >= existingLast ? incoming : existing;
              }
              return { ...prev, "1D": merged };
            }
            if (res.fallbackCount === activeSymbols.length && prev["1D"]) {
              return prev;
            }
            return { ...prev, "1D": res.barsBySymbol };
          });
          if (res.fallbackCount === 0 && !quoteFallback.current) setIsFallback(false);
        })
        .catch(() => {});
    };
    load(false);
    const timer = window.setInterval(() => load(true), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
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
              onNavigateWithFocus={(target) => setFocusTarget(target)}
            />
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
};
