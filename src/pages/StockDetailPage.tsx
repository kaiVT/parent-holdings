import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { holdingName, type BaseHolding } from "../data/holdings";
import { COPY, RANGES, type Locale, type RangeKey } from "../data/i18n";
import {
  buildSingleStockSeries,
  formatEtTimestamp,
  formatMoney,
  formatShares,
  formatSignedMoney,
  formatSignedPct,
  formatWeight,
  type ChartPoint,
} from "../lib/chartMath";
import {
  fetchSymbolBars,
  getFallbackSymbolBars,
  isUsMarketRegularHours,
  rangeToCnbcKey,
  type CnbcChartKey,
  type PriceBar,
  type Quote,
} from "../lib/market";
import { InteractiveChart } from "../components/InteractiveChart";
import { EditPositionSheet, type EditMode } from "../components/EditPositionSheet";
import { ThemeSheet } from "../components/ThemeSheet";
import type { ThemePref } from "../lib/storage";

interface Props {
  positions: BaseHolding[];
  quotes: Record<string, Quote>;
  dailyCloses: Record<string, PriceBar[]> | null;
  weekMissing: boolean;
  locale: Locale;
  onLocaleChange: (loc: Locale) => void;
  theme: ThemePref;
  onThemeChange: (theme: ThemePref) => void;
  onUpdatePosition: (symbol: string, nextQty: number, nextAvg: number) => void;
  onNavigateWithFocus: (target: "positions" | "search") => void;
}

export const StockDetailPage: React.FC<Props> = ({
  positions,
  quotes,
  dailyCloses,
  weekMissing,
  locale,
  onLocaleChange,
  theme,
  onThemeChange,
  onUpdatePosition,
}) => {
  const { symbol = "" } = useParams();
  const navigate = useNavigate();
  const sym = symbol.toUpperCase();

  const [range, setRange] = useState<RangeKey>("1D");
  const [loaded, setLoaded] = useState<{ key: CnbcChartKey; sym: string; bars: PriceBar[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [scrubPoint, setScrubPoint] = useState<ChartPoint | null>(null);
  const [editMode, setEditMode] = useState<EditMode | null>(null);
  const [themeOpen, setThemeOpen] = useState(false);

  // history.length also counts pages outside this app, so a directly opened link used to leave the site.
  // The router's own entry index is > 0 only when the previous entry is one of our pages.
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate("/", { replace: true });
  };

  const t = COPY[locale];
  const holding = positions.find((p) => p.symbol === sym);
  const quote = quotes[sym];

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [sym]);

  useEffect(() => {
    setScrubPoint(null);
    let cancelled = false;
    const cnbcKey = rangeToCnbcKey(range);
    let liveApplied = false;
    const setBars = (bars: PriceBar[]) => setLoaded({ key: cnbcKey, sym, bars });
    setLoading(true);
    getFallbackSymbolBars(sym, cnbcKey).then((fb) => {
      if (!cancelled && !liveApplied && fb.length > 0) {
        setBars(fb);
        setLoading(false);
      }
    });
    const loadLive = (forceRefresh: boolean) => {
      fetchSymbolBars(sym, cnbcKey, forceRefresh)
        .then((res) => {
          if (cancelled) return;
          if (res.bars.length > 0 && !res.isFallback) {
            liveApplied = true;
            setBars(res.bars);
          } else if (res.bars.length > 0 && !liveApplied) {
            setBars(res.bars);
          }
          setLoading(false);
        })
        .catch(() => {
          if (!cancelled) setLoading(false);
        });
    };
    loadLive(false);
    const timer = window.setInterval(() => loadLive(true), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sym, range]);

  const totalPortfolioEquity = useMemo(() => {
    let sum = 0;
    for (const p of positions) {
      const q = quotes[p.symbol];
      sum += p.quantity * (q?.last ?? p.averagePrice);
    }
    return sum;
  }, [positions, quotes]);

  const series = useMemo(() => {
    // Bars of the previous range or stock must not be drawn (or measured) as this one.
    if (!holding || !quote || !loaded || loaded.sym !== sym || loaded.key !== rangeToCnbcKey(range)) return null;
    if (range === "1W" && !dailyCloses) return null;
    return buildSingleStockSeries(range, holding, quote, loaded.bars, dailyCloses?.[sym] ?? []);
  }, [range, sym, holding, quote, loaded, dailyCloses]);


  if (!holding) {
    return (
      <div className="page-shell">
        <div className="detail-top-bar">
          <button
            type="button"
            className="icon-circle-btn"
            onClick={goBack}
            aria-label={t.back}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
        </div>
        <p className="empty-state">{t.notFound}</p>
        <button type="button" className="btn-primary" onClick={goBack}>
          {t.backHome}
        </button>
      </div>
    );
  }

  const livePrice = quote?.last ?? holding.averagePrice;
  const prevClose = quote?.previousClose ?? livePrice;

  const marketOpen = isUsMarketRegularHours(quotes);
  const rawSeriesChange = (series?.currentValue ?? livePrice) - (series?.baseline ?? prevClose);
  const useQuoteClose1D =
    !scrubPoint &&
    range === "1D" &&
    quote != null &&
    (Math.abs(rawSeriesChange) < 1e-6 || Math.abs(quote.change) > 1e-6);

  const displayPrice = scrubPoint
    ? scrubPoint.value
    : useQuoteClose1D
    ? quote.last
    : series?.currentValue ?? livePrice;
  const baseline = series?.baseline ?? prevClose;
  const displayChange = scrubPoint
    ? scrubPoint.value - baseline
    : useQuoteClose1D
    ? quote.change
    : rawSeriesChange;
  const displayPct = scrubPoint
    ? baseline > 0
      ? (displayChange / baseline) * 100
      : 0
    : useQuoteClose1D
    ? quote.changePct
    : baseline > 0
    ? (displayChange / baseline) * 100
    : 0;
  const isFlat = Math.abs(displayChange) < 1e-6 && Math.abs(displayPct) < 1e-4;
  const isUp = displayChange > 0;

  const periodLabel = scrubPoint
    ? formatEtTimestamp(scrubPoint.t, range, locale)
    : range === "1D" && !marketOpen
    ? `${t.atClose} · ${t.closeTime}`
    : t.rangeLabels[range];

  const marketValue = holding.quantity * livePrice;
  const costBasis = holding.quantity * holding.averagePrice;
  const diversityPct =
    totalPortfolioEquity > 0 ? (marketValue / totalPortfolioEquity) * 100 : 0;
  const perShareToday = quote ? quote.change : livePrice - prevClose;
  const todayDollar = holding.quantity * perShareToday;
  const todayPct = quote ? quote.changePct : prevClose > 0 ? ((livePrice - prevClose) / prevClose) * 100 : 0;
  const totalDollar = marketValue - costBasis;
  const totalPct = costBasis > 0 ? (totalDollar / costBasis) * 100 : 0;

  const donutR = 9;
  const donutCirc = 2 * Math.PI * donutR;
  const donutDash = (Math.min(100, Math.max(0, diversityPct)) / 100) * donutCirc;

  return (
    <div className="page-shell">
      <div className="detail-top-bar">
        <button
          type="button"
          className="icon-circle-btn"
          data-testid="back-btn"
          onClick={goBack}
          aria-label={t.back}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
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
            onClick={() => onLocaleChange(locale === "en" ? "zh" : "en")}
          aria-label="Switch language"
        >
          <span className={locale === "en" ? "loc-on" : "loc-off"}>EN</span>
          <span className="loc-sep">/</span>
          <span className={locale === "zh" ? "loc-on" : "loc-off"}>中</span>
          </button>
        </div>
      </div>

      <header className="detail-header">
        <div className="eyebrow">{holding.symbol}</div>
        <h1 className="detail-name">{holdingName(holding, locale)}</h1>
        <div className="big-value" data-testid="stock-price">
          {formatMoney(displayPrice)}
        </div>

        <div className="change-row">
          <span className={`change-main ${isFlat ? "flat" : isUp ? "up" : "down"}`}>
            {!isFlat && (
              <svg className="tri-icon" viewBox="0 0 10 8" aria-hidden="true">
                {isUp ? (
                  <path d="M5 0.5L9.5 7.5H0.5L5 0.5Z" fill="currentColor" />
                ) : (
                  <path d="M5 7.5L0.5 0.5H9.5L5 7.5Z" fill="currentColor" />
                )}
              </svg>
            )}
            <span>
              {isFlat
                ? "$0.00 (0.00%)"
                : `${formatSignedMoney(displayChange)} (${formatSignedPct(displayPct)})`}
            </span>
          </span>
          <span className="change-period">{periodLabel}</span>
        </div>

        <p className="detail-plain">
          {locale === "zh" ? holding.plainZh : holding.plainEn}
        </p>
      </header>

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

      <section className="chart-section">
        <InteractiveChart
          series={series}
          range={range}
          locale={locale}
          loading={loading}
          showLiveDot={marketOpen}
          onScrub={setScrubPoint}
        />

        <div className="range-bar" role="tablist" aria-label="Stock chart range">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              role="tab"
              aria-selected={r === range}
              data-range-btn={r}
              className={`range-btn ${r === range ? "active" : ""}`}
              onClick={() => setRange(r)}
            >
              <span>{r}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="position-card">
        <h2>{t.yourPosition}</h2>
        <div className="pos-grid">
          <div className="pos-cell">
            <span className="pos-label">{t.shares}</span>
            <span className="pos-val" data-testid="pos-shares">
              {locale === "zh"
                ? `${formatShares(holding.quantity)} ${t.sharesUnit}`
                : formatShares(holding.quantity)}
            </span>
          </div>

          <div className="pos-cell">
            <span className="pos-label">{t.marketValue}</span>
            <span className="pos-val" data-testid="pos-market-value">
              {formatMoney(marketValue)}
            </span>
          </div>

          <div className="pos-cell">
            <span className="pos-label">{t.averageCost}</span>
            <span className="pos-val" data-testid="pos-avg-cost">
              {formatMoney(holding.averagePrice)}
            </span>
          </div>

          <div className="pos-cell">
            <span className="pos-label">{t.portfolioDiversity}</span>
            <span className="pos-val pos-diversity">
              <span>{formatWeight(diversityPct, 2)}</span>
              <svg className="donut-svg" viewBox="0 0 24 24" aria-hidden="true">
                <circle
                  cx="12"
                  cy="12"
                  r={donutR}
                  fill="none"
                  className="donut-track"
                  strokeWidth="2.4"
                />
                <circle
                  cx="12"
                  cy="12"
                  r={donutR}
                  fill="none"
                  className="donut-fill"
                  strokeWidth="2.4"
                  strokeDasharray={`${donutDash.toFixed(2)} ${donutCirc.toFixed(2)}`}
                  transform="rotate(-90 12 12)"
                />
              </svg>
            </span>
          </div>
        </div>

        <div className="pos-actions">
          <button
            type="button"
            className="btn-primary"
            data-testid="add-pos-btn"
            onClick={() => setEditMode("add")}
          >
            {t.add}
          </button>
          <button
            type="button"
            className="btn-secondary"
            data-testid="reduce-pos-btn"
            onClick={() => setEditMode("reduce")}
          >
            {t.reduce}
          </button>
        </div>
      </section>

      <section className="returns-list">
        <div className="return-row">
          <span className="return-label">{t.todaysReturn}</span>
          <span className={`return-val ${Math.abs(todayDollar) < 1e-6 && Math.abs(todayPct) < 1e-4 ? "flat" : todayDollar > 0 ? "up" : "down"}`}>
            {Math.abs(todayDollar) < 1e-6 && Math.abs(todayPct) < 1e-4 ? "$0.00 (0.00%)" : `${formatSignedMoney(todayDollar)} (${formatSignedPct(todayPct)})`}
          </span>
        </div>
        <div className="return-row">
          <span className="return-label">{t.totalReturn}</span>
          <span className={`return-val ${totalDollar >= 0 ? "up" : "down"}`}>
            {formatSignedMoney(totalDollar)} ({formatSignedPct(totalPct)})
          </span>
        </div>
      </section>

      <EditPositionSheet
        open={editMode !== null}
        mode={editMode || "add"}
        holding={holding}
        currentPrice={livePrice}
        locale={locale}
        onConfirm={(nextQty, nextAvg) => {
          onUpdatePosition(holding.symbol, nextQty, nextAvg);
          if (nextQty <= 1e-8) {
            navigate("/");
          }
        }}
        onClose={() => setEditMode(null)}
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
