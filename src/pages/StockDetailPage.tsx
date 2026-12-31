import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { holdingName, type BaseHolding } from "../data/holdings";
import { COPY, type Locale, type RangeKey } from "../data/i18n";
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
import { barsMatchSession, expectedSessionDate } from "../lib/session";
import { buildSingleStockSeries1DExtended, buildPortfolioSeries1DPreMarket } from "../lib/chartMath";
import { useExtendedView } from "../lib/extendedView";
import { useValueFlash } from "../lib/useValueFlash";
import { formatClockEt } from "../lib/session";
import { InteractiveChart } from "../components/InteractiveChart";
import { RangeTabs } from "../components/RangeTabs";
import { EditPositionSheet, type EditMode } from "../components/EditPositionSheet";
import { ThemeSheet } from "../components/ThemeSheet";
import { LimitFillBanner } from "../components/LimitControls";
import { RollingNumber } from "../components/RollingNumber";
import type { LimitFill, LimitOrder } from "../lib/storage";
import type { ThemePref } from "../lib/storage";

interface Props {
  positions: BaseHolding[];
  quotes: Record<string, Quote>;
  dailyCloses: Record<string, PriceBar[]> | null;
  weekMissing: boolean;
  bars1D: Record<string, PriceBar[]>;
  isFallback: boolean;
  locale: Locale;
  onLocaleChange: (loc: Locale) => void;
  theme: ThemePref;
  onThemeChange: (theme: ThemePref) => void;
  onUpdatePosition: (symbol: string, nextQty: number, nextAvg: number) => void;
  limitOrders?: LimitOrder[];
  limitFills?: LimitFill[];
  onPlaceLimit?: (symbol: string, targetPrice: number, shares: number, name?: string) => void;
  onCancelLimit?: (id: string) => void;
  onNavigateWithFocus: (target: "positions" | "search") => void;
}

export const StockDetailPage: React.FC<Props> = ({
  positions,
  quotes,
  dailyCloses,
  weekMissing,
  bars1D,
  isFallback,
  locale,
  onLocaleChange,
  theme,
  onThemeChange,
  onUpdatePosition,
  limitOrders = [],
  limitFills = [],
  onPlaceLimit,
  onCancelLimit,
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
  // #9: read inside the loader without restarting it.
  const quotesRef = useRef(quotes);
  quotesRef.current = quotes;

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
    // #9: fallback 1D bars are only shown when they belong to the session that should be shown now.
    const fallbackOk = (bars: PriceBar[]) =>
      cnbcKey !== "1D" || barsMatchSession(bars, expectedSessionDate(quotesRef.current));
    let retry: number | undefined;
    getFallbackSymbolBars(sym, cnbcKey).then((fb) => {
      if (!cancelled && !liveApplied && fb.length > 0 && fallbackOk(fb)) {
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
          } else if (res.bars.length > 0 && !liveApplied && fallbackOk(res.bars)) {
            setBars(res.bars);
          }
          if (res.isFallback && cnbcKey === "1D" && !liveApplied) {
            window.clearTimeout(retry);
            retry = window.setTimeout(() => loadLive(true), 10_000);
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
      window.clearTimeout(retry);
    };
  }, [sym, range]);

  const ext = useExtendedView(positions, quotes, bars1D, isFallback);
  const ms = ext.state;
  const totalPortfolioEquity = ext.showExtended ? ext.latestTotal : ext.closeTotal;
  const preMarket1DActive = range === "1D" && ext.extIsPre && ext.showExtended;

  const series = useMemo(() => {
    if (!holding || !quote) return null;
    if (preMarket1DActive) {
      const lp = ext.latest[sym] ?? quote.last;
      const bars = loaded && loaded.sym === sym && loaded.key === "1D" ? loaded.bars : [];
      return buildPortfolioSeries1DPreMarket(
        [{ ...holding, quantity: 1 }],
        { [sym]: quote },
        { [sym]: bars },
        { todayKey: ms.todayKey, nowMs: ms.nowMs, latest: { [sym]: lp } }
      );
    }
    // Bars of the previous range or stock must not be drawn (or measured) as this one.
    if (!loaded || loaded.sym !== sym || loaded.key !== rangeToCnbcKey(range)) return null;
    // #9: never draw 1D bars from another session (e.g. fallback shown before the quotes arrived).
    if (range === "1D" && !barsMatchSession(loaded.bars, expectedSessionDate(quotes))) return null;
    if (range === "1W" && !dailyCloses) return null;
    if (range === "1D" && ext.showAfterHoursChart) {
      const lp = ext.latest[sym] ?? quote.last;
      return buildSingleStockSeries1DExtended(holding, quote, loaded.bars, {
        closeMin: ms.closeMin,
        extEndMin: ms.extEndMin,
        drawUntilMs: ms.phase === "post" ? ms.nowMs : ms.extEndMs,
        latest: { [sym]: lp },
      });
    }
    const base = buildSingleStockSeries(range, holding, quote, loaded.bars, dailyCloses?.[sym] ?? [], ms.closeMin);
    if (range === "1D" && ms.closeMin !== 960) return { ...base, closeMin: ms.closeMin };
    return base;
  }, [range, preMarket1DActive, sym, holding, quote, loaded, dailyCloses, ext, ms]);


  const liveForFlash = holding ? (ext.showExtended ? ext.latest[sym] ?? (quote?.last ?? holding.averagePrice) : (quote?.last ?? holding.averagePrice)) : 0;
  const detailPriceFlash = useValueFlash(liveForFlash, !scrubPoint && Boolean(holding && quote));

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

  const closePrice = quote?.last ?? holding.averagePrice;
  const livePrice = ext.showExtended ? ext.latest[sym] ?? closePrice : closePrice;
  const prevClose = quote?.previousClose ?? livePrice;

  const marketOpen = ms.phase === "regular" && isUsMarketRegularHours(quotes);
  const rawSeriesChange = (series?.currentValue ?? closePrice) - (series?.baseline ?? prevClose);
  const useQuoteClose1D =
    !scrubPoint &&
    range === "1D" &&
    quote != null &&
    (Math.abs(rawSeriesChange) < 1e-6 || Math.abs(quote.change) > 1e-6);

  const baseline = series?.baseline ?? prevClose;
  const regularDisplayPrice = useQuoteClose1D ? quote.last : series?.currentValue ?? closePrice;
  // Outside regular hours the big price is the latest extended price (1D); longer ranges keep the close.
  const displayPrice = scrubPoint
    ? scrubPoint.value
    : ext.showExtended
    ? livePrice
    : regularDisplayPrice;
  const extChange = (ext.latest[sym] ?? closePrice) - closePrice;
  const extPct = closePrice > 0 ? (extChange / closePrice) * 100 : 0;
  const extUp = extChange >= 0;
  const lastSessionChange = quote ? quote.change : closePrice - prevClose;
  const lastSessionPct = quote ? quote.changePct : prevClose > 0 ? (lastSessionChange / prevClose) * 100 : 0;
  const lastSessionUp = lastSessionChange >= 0;

  const displayChange = scrubPoint
    ? scrubPoint.value - baseline
    : preMarket1DActive
    ? extChange
    : ext.showExtended && range !== "1D" && series
    ? series.currentValue - series.baseline
    : useQuoteClose1D
    ? quote.change
    : rawSeriesChange;
  const displayPct = scrubPoint
    ? baseline > 0
      ? (displayChange / baseline) * 100
      : 0
    : preMarket1DActive
    ? extPct
    : ext.showExtended && range !== "1D" && series
    ? series.baseline > 0
      ? (displayChange / series.baseline) * 100
      : 0
    : useQuoteClose1D
    ? quote.changePct
    : baseline > 0
    ? (displayChange / baseline) * 100
    : 0;
  const closeClock = ms.closeMin === 960 ? t.closeTime : formatClockEt(ms.closeMs, locale);
  const sessionIsToday = ms.sessionDate === ms.todayKey;
  const periodLabel = scrubPoint
    ? formatEtTimestamp(scrubPoint.t, range, locale)
    : preMarket1DActive
    ? t.preMarket
    : range === "1D"
    ? ext.showExtended
      ? sessionIsToday
        ? t.rangeLabels["1D"]
        : t.lastSession
      : !marketOpen
      ? `${t.atClose} · ${closeClock}`
      : t.rangeLabels[range]
    : ext.showExtended
    ? `${t.rangeLabels[range]} · ${t.toClose}`
    : t.rangeLabels[range];
  // Without a series there is no baseline for this period (1W closes missing or still loading, history
  // not loaded yet): show a dash instead of letting the day's change stand in for the period gain.
  const periodUnavailable = range !== "1D" && !series;
  const isFlat = Math.abs(displayChange) < 1e-6 && Math.abs(displayPct) < 1e-4;
  const isUp = displayChange > 0;


  const marketValue = holding.quantity * livePrice;
  const costBasis = holding.quantity * holding.averagePrice;
  const diversityPct =
    totalPortfolioEquity > 0 ? (marketValue / totalPortfolioEquity) * 100 : 0;
  const usePreDelta = ext.extIsPre && ext.showExtended;
  const perShareToday = usePreDelta ? livePrice - closePrice : quote ? quote.change : livePrice - prevClose;
  const todayDollar = holding.quantity * perShareToday;
  const todayPct = usePreDelta
    ? closePrice > 0
      ? ((livePrice - closePrice) / closePrice) * 100
      : 0
    : quote
    ? quote.changePct
    : prevClose > 0
    ? ((livePrice - prevClose) / prevClose) * 100
    : 0;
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
        <div
          className={`big-value ph-tick-hero${detailPriceFlash ? ` ph-tick-${detailPriceFlash}` : ""}`}
          data-testid="stock-price"
        >
          <RollingNumber value={formatMoney(displayPrice)} animate={!scrubPoint} />
        </div>

        <div className="detail-change-wrap">
        <div className="detail-change-left">
        <div className="change-row">
          <span className={`change-main ${periodUnavailable ? "flat" : isFlat ? "flat" : isUp ? "up" : "down"}`}>
            {!isFlat && !periodUnavailable && (
              <svg className="tri-icon" viewBox="0 0 10 8" aria-hidden="true">
                {isUp ? (
                  <path d="M5 0.5L9.5 7.5H0.5L5 0.5Z" fill="currentColor" />
                ) : (
                  <path d="M5 7.5L0.5 0.5H9.5L5 7.5Z" fill="currentColor" />
                )}
              </svg>
            )}
            <span data-testid="stock-change">
              {periodUnavailable
                ? "—"
                : isFlat
                ? "$0.00 (0.00%)"
                : `${formatSignedMoney(displayChange)} (${formatSignedPct(displayPct)})`}
            </span>
          </span>
          <span className="change-period">{periodLabel}</span>
        </div>
        {ext.showExtended && (
          <div className="change-row change-row-ext" data-testid="stock-extended">
            {preMarket1DActive && !scrubPoint ? (
              <>
                <span className={`change-main ${lastSessionUp ? "up" : "down"}`}>
                  <svg className="tri-icon" viewBox="0 0 10 8" aria-hidden="true">
                    {lastSessionUp ? (
                      <path d="M5 0.5L9.5 7.5H0.5L5 0.5Z" fill="currentColor" />
                    ) : (
                      <path d="M5 7.5L0.5 0.5H9.5L5 7.5Z" fill="currentColor" />
                    )}
                  </svg>
                  <span>
                    {formatSignedMoney(lastSessionChange)} ({formatSignedPct(lastSessionPct)})
                  </span>
                </span>
                <span className="change-period">{t.lastSession}</span>
              </>
            ) : (
              <>
                <span className={`change-main ${extUp ? "up" : "down"}`}>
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
                <span className="change-period">{ext.extIsPre ? t.preMarket : t.afterHours}</span>
              </>
            )}
          </div>
        )}
        </div>
        {ext.showExtended && (
          <div className="updated-compact detail-updated" data-testid="stock-price-kind">
            <div>{ext.extIsPre ? t.preMarketPrice : t.afterHoursPrice}</div>
            <div>{ext.extTimeMs ? formatClockEt(ext.extTimeMs, locale) : formatClockEt(ms.extEndMs, locale)}</div>
          </div>
        )}
        </div>

        <p className="detail-plain">
          {locale === "zh" ? holding.plainZh : holding.plainEn}
        </p>
      </header>

      <LimitFillBanner fills={limitFills} locale={locale} />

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
          showLiveDot={(marketOpen && ms.phase === "regular") || preMarket1DActive}
          animationKey={sym}
          onScrub={setScrubPoint}
        />

        <RangeTabs
          range={range}
          onChange={setRange}
          variant="detail"
          ariaLabel="Stock chart range"
        />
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

        {limitOrders
          .filter((o) => o.symbol === sym)
          .map((o) => (
            <div className="limit-pending" key={o.id} data-testid="limit-pending-line">
              <span>{t.limitPendingLine(formatMoney(o.targetPrice), formatShares(o.shares))}</span>
              <button type="button" className="limit-cancel" onClick={() => onCancelLimit?.(o.id)} data-testid="limit-pending-cancel">
                {t.limitCancel}
              </button>
            </div>
          ))}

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
        onPlaceLimit={onPlaceLimit ? (target, shares) => onPlaceLimit(sym, target, shares, holding.name) : undefined}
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
