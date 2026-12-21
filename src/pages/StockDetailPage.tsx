import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import type { BaseHolding } from "../data/holdings";
import { COPY, RANGES, type Locale, type RangeKey } from "../data/i18n";
import {
  buildSingleStockSeries,
  formatEtTimestamp,
  formatMoney,
  formatShares,
  formatSignedMoney,
  formatSignedPct,
  type ChartPoint,
} from "../lib/chartMath";
import {
  fetchSymbolBars,
  getFallbackSymbolBars,
  rangeToCnbcKey,
  type PriceBar,
  type Quote,
} from "../lib/market";
import { InteractiveChart } from "../components/InteractiveChart";
import { BottomNav, type NavTab } from "../components/BottomNav";
import { EditPositionSheet, type EditMode } from "../components/EditPositionSheet";

interface Props {
  positions: BaseHolding[];
  quotes: Record<string, Quote>;
  locale: Locale;
  onLocaleChange: (loc: Locale) => void;
  onUpdatePosition: (symbol: string, nextQty: number, nextAvg: number) => void;
  onNavigateWithFocus: (target: "positions" | "search") => void;
}

export const StockDetailPage: React.FC<Props> = ({
  positions,
  quotes,
  locale,
  onLocaleChange,
  onUpdatePosition,
  onNavigateWithFocus,
}) => {
  const { symbol = "" } = useParams();
  const navigate = useNavigate();
  const sym = symbol.toUpperCase();

  const [range, setRange] = useState<RangeKey>("1D");
  const [bars, setBars] = useState<PriceBar[]>([]);
  const [loading, setLoading] = useState(true);
  const [scrubPoint, setScrubPoint] = useState<ChartPoint | null>(null);
  const [editMode, setEditMode] = useState<EditMode | null>(null);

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
    if (!holding) return null;
    return buildSingleStockSeries(range, holding, quote, bars);
  }, [range, holding, quote, bars]);

  const handleNav = (tab: NavTab) => {
    if (tab === "overview") {
      navigate("/");
    } else if (tab === "positions") {
      onNavigateWithFocus("positions");
      navigate("/");
    } else if (tab === "search") {
      onNavigateWithFocus("search");
      navigate("/");
    }
  };

  if (!holding) {
    return (
      <div className="page-shell">
        <div className="detail-top-bar">
          <button
            type="button"
            className="icon-circle-btn"
            onClick={() => navigate("/")}
            aria-label={t.back}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
        </div>
        <p className="empty-state">{t.notFound}</p>
        <button type="button" className="btn-primary" onClick={() => navigate("/")}>
          {t.backHome}
        </button>
        <BottomNav active="positions" locale={locale} onSelect={handleNav} />
      </div>
    );
  }

  const livePrice = quote?.last ?? holding.averagePrice;
  const prevClose = quote?.previousClose ?? livePrice;

  const displayPrice = scrubPoint ? scrubPoint.value : series?.currentValue ?? livePrice;
  const baseline = series?.baseline ?? prevClose;
  const displayChange = displayPrice - baseline;
  const displayPct = baseline > 0 ? (displayChange / baseline) * 100 : 0;
  const isUp = displayChange >= 0;

  const periodLabel = scrubPoint
    ? formatEtTimestamp(scrubPoint.t, range, locale)
    : t.rangeLabels[range];

  const marketValue = holding.quantity * livePrice;
  const costBasis = holding.quantity * holding.averagePrice;
  const diversityPct =
    totalPortfolioEquity > 0 ? (marketValue / totalPortfolioEquity) * 100 : 0;
  const todayDollar = holding.quantity * (livePrice - prevClose);
  const todayPct = prevClose > 0 ? ((livePrice - prevClose) / prevClose) * 100 : 0;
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
          onClick={() => navigate("/")}
          aria-label={t.back}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 18l-6-6 6-6" />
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

      <header className="detail-header">
        <div className="eyebrow">{holding.symbol}</div>
        <h1 className="detail-name">{holding.name}</h1>
        <div className="big-value" data-testid="stock-price">
          {formatMoney(displayPrice)}
        </div>

        <div className="change-row">
          <span className={`change-main ${isUp ? "up" : "down"}`}>
            <svg className="tri-icon" viewBox="0 0 10 8" aria-hidden="true">
              {isUp ? (
                <path d="M5 0.5L9.5 7.5H0.5L5 0.5Z" fill="currentColor" />
              ) : (
                <path d="M5 7.5L0.5 0.5H9.5L5 7.5Z" fill="currentColor" />
              )}
            </svg>
            <span>
              {formatSignedMoney(displayChange)} ({formatSignedPct(displayPct)})
            </span>
          </span>
          <span className="change-period">{periodLabel}</span>
        </div>

        <p className="detail-plain">
          {locale === "zh" ? holding.plainZh : holding.plainEn}
        </p>
      </header>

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
              {r}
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
              <span>{diversityPct.toFixed(2)}%</span>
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
          <span className={`return-val ${todayDollar >= 0 ? "up" : "down"}`}>
            {formatSignedMoney(todayDollar)} ({formatSignedPct(todayPct)})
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
        onLocaleChange={onLocaleChange}
        onConfirm={(nextQty, nextAvg) => {
          onUpdatePosition(holding.symbol, nextQty, nextAvg);
          if (nextQty <= 1e-8) {
            navigate("/");
          }
        }}
        onClose={() => setEditMode(null)}
      />

      <BottomNav active="positions" locale={locale} onSelect={handleNav} />
    </div>
  );
};
