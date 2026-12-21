import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { BaseHolding } from "../data/holdings";
import { COPY, RANGES, type Locale, type MetricKey, type RangeKey } from "../data/i18n";
import {
  buildPortfolioSeriesRange,
  formatEtTimestamp,
  formatMoney,
  formatShares,
  formatSignedMoney,
  formatSignedPct,
  formatUpdatedEt,
  type ChartPoint,
} from "../lib/chartMath";
import type { PriceBar, Quote } from "../lib/market";
import { InteractiveChart } from "../components/InteractiveChart";
import { Sparkline } from "../components/Sparkline";
import { DisplaySheet } from "../components/DisplaySheet";
import { BottomNav, type NavTab } from "../components/BottomNav";

interface Props {
  positions: BaseHolding[];
  quotes: Record<string, Quote>;
  bars1D: Record<string, PriceBar[]>;
  barsForRange: Record<string, PriceBar[]> | null;
  range: RangeKey;
  onRangeChange: (r: RangeKey) => void;
  rangeLoading: boolean;
  locale: Locale;
  onLocaleChange: (loc: Locale) => void;
  metric: MetricKey;
  onMetricChange: (m: MetricKey) => void;
  updatedAt: number;
  isFallback: boolean;
  focusTarget?: "positions" | "search" | null;
  onClearFocusTarget?: () => void;
}

export const HomePage: React.FC<Props> = ({
  positions,
  quotes,
  bars1D,
  barsForRange,
  range,
  onRangeChange,
  rangeLoading,
  locale,
  onLocaleChange,
  metric,
  onMetricChange,
  updatedAt,
  isFallback,
  focusTarget,
  onClearFocusTarget,
}) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [displayOpen, setDisplayOpen] = useState(false);
  const [scrubPoint, setScrubPoint] = useState<ChartPoint | null>(null);
  const [activeNav, setActiveNav] = useState<NavTab>("overview");

  const positionsRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const t = COPY[locale];

  // Clear scrub when range changes
  useEffect(() => {
    setScrubPoint(null);
  }, [range]);

  useEffect(() => {
    if (!focusTarget) return;
    if (focusTarget === "positions") {
      setActiveNav("positions");
      positionsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (focusTarget === "search") {
      setActiveNav("search");
      positionsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => searchInputRef.current?.focus(), 200);
    }
    onClearFocusTarget?.();
  }, [focusTarget, onClearFocusTarget]);

  const series = useMemo(() => {
    if (Object.keys(quotes).length === 0 || !barsForRange) return null;
    return buildPortfolioSeriesRange(range, positions, quotes, barsForRange);
  }, [range, positions, quotes, barsForRange]);

  const liveTotal = useMemo(() => {
    let sum = 0;
    for (const pos of positions) {
      const q = quotes[pos.symbol];
      sum += pos.quantity * (q?.last ?? pos.averagePrice);
    }
    return sum;
  }, [positions, quotes]);
  const hasQuotes = Object.keys(quotes).length > 0;

  const displayValue = scrubPoint
    ? scrubPoint.value
    : series
    ? series.currentValue
    : liveTotal;
  const baseline = series?.baseline ?? displayValue;
  const displayChange = displayValue - baseline;
  const displayPct = baseline > 0 ? (displayChange / baseline) * 100 : 0;
  const isUp = displayChange >= 0;

  const periodLabel = scrubPoint
    ? formatEtTimestamp(scrubPoint.t, range, locale)
    : t.rangeLabels[range];

  const topMovers = useMemo(() => {
    const scored = positions.map((h) => {
      const quote = quotes[h.symbol];
      const last = quote?.last ?? h.averagePrice;
      const prev = quote?.previousClose ?? last;
      const pct = prev > 0 ? ((last - prev) / prev) * 100 : 0;
      return { symbol: h.symbol, pct };
    });
    if (scored.length === 0) return { gainer: null, loser: null };
    const ranked = [...scored].sort((a, b) => b.pct - a.pct || a.symbol.localeCompare(b.symbol));
    const gainer = ranked[0];
    if (ranked.length < 2) return { gainer, loser: null };
    let loser = ranked[ranked.length - 1];
    if (loser.symbol === gainer.symbol) {
      loser = ranked[ranked.length - 2];
    }
    return { gainer, loser };
  }, [positions, quotes]);

  const sortedHoldings = useMemo(() => {
    const qLower = query.trim().toLowerCase();
    return positions
      .map((h) => {
        const quote = quotes[h.symbol];
        const last = quote?.last ?? h.averagePrice;
        const prev = quote?.previousClose ?? last;
        const equity = h.quantity * last;
        const cost = h.quantity * h.averagePrice;
        const todayDollar = h.quantity * (last - prev);
        const todayPct = prev > 0 ? ((last - prev) / prev) * 100 : 0;
        const totalDollar = equity - cost;
        const totalPct = cost > 0 ? (totalDollar / cost) * 100 : 0;
        return {
          holding: h,
          quote,
          last,
          equity,
          todayDollar,
          todayPct,
          totalDollar,
          totalPct,
        };
      })
      .filter((item) => {
        if (!qLower) return true;
        return (
          item.holding.symbol.toLowerCase().includes(qLower) ||
          item.holding.name.toLowerCase().includes(qLower) ||
          item.holding.plainEn.toLowerCase().includes(qLower) ||
          item.holding.plainZh.toLowerCase().includes(qLower)
        );
      })
      .sort((a, b) => b.equity - a.equity);
  }, [positions, quotes, query]);

  const handleNav = (tab: NavTab) => {
    setActiveNav(tab);
    if (tab === "overview") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (tab === "positions") {
      positionsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (tab === "search") {
      positionsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => searchInputRef.current?.focus(), 180);
    }
  };

  const renderPill = (item: (typeof sortedHoldings)[number]) => {
    let text = "";
    let positive = true;
    switch (metric) {
      case "lastPrice":
        text = formatMoney(item.last);
        positive = item.todayPct >= 0;
        break;
      case "percentChange":
        text = formatSignedPct(item.todayPct);
        positive = item.todayPct >= 0;
        break;
      case "equity":
        text = formatMoney(item.equity);
        positive = item.todayPct >= 0;
        break;
      case "todayReturn":
        text = formatSignedMoney(item.todayDollar);
        positive = item.todayDollar >= 0;
        break;
      case "totalReturn":
        text = formatSignedMoney(item.totalDollar);
        positive = item.totalDollar >= 0;
        break;
      case "totalPercentChange":
        text = formatSignedPct(item.totalPct);
        positive = item.totalPct >= 0;
        break;
    }
    return (
      <span className={`metric-pill ${positive ? "up-bg" : "down-bg"}`}>
        {text}
      </span>
    );
  };

  return (
    <div className="page-shell">
      <header className="home-top">
        <div className="eyebrow-row">
          <span className="eyebrow">{t.appTitle}</span>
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

        <div className="big-value" data-testid="headline-equity">
          {hasQuotes || series ? formatMoney(displayValue) : "—"}
        </div>

        <div className="change-row" data-testid="headline-change">
          <span className={`change-main ${isUp ? "up" : "down"}`}>
            <svg className="tri-icon" viewBox="0 0 10 8" aria-hidden="true">
              {isUp ? (
                <path d="M5 0.5L9.5 7.5H0.5L5 0.5Z" fill="currentColor" />
              ) : (
                <path d="M5 7.5L0.5 0.5H9.5L5 7.5Z" fill="currentColor" />
              )}
            </svg>
            <span style={series ? undefined : { visibility: "hidden" }}>
              {formatSignedMoney(displayChange)} ({formatSignedPct(displayPct)})
            </span>
          </span>
          <span className="change-period" data-testid="headline-period">
            {periodLabel}
          </span>
        </div>

        <div className="updated-row" data-testid="updated-time">
          {t.updatedPrefix} {formatUpdatedEt(updatedAt, locale)}
        </div>

        {isFallback && (
          <div className="fallback-banner" role="status">
            {t.fallbackNotice}
          </div>
        )}

        {series?.staleGap && series.historyAsOf && (
          <div className="fallback-banner" role="status" data-testid="stale-history-note">
            {t.staleHistoryNotice(formatEtTimestamp(series.historyAsOf, "1D", locale))}
          </div>
        )}
      </header>

      <section className="chart-section">
        <InteractiveChart
          series={series}
          range={range}
          locale={locale}
          loading={rangeLoading}
          onScrub={setScrubPoint}
        />

        <div className="range-bar" role="tablist" aria-label="Chart range">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              role="tab"
              aria-selected={r === range}
              data-range-btn={r}
              className={`range-btn ${r === range ? "active" : ""}`}
              onClick={() => onRangeChange(r)}
            >
              {r}
            </button>
          ))}
        </div>
      </section>

      {(topMovers.gainer || topMovers.loser) && (
        <section className="top-mover-strip" data-testid="top-mover-strip" aria-label={locale === "zh" ? "今日领涨领跌" : "Top mover"}>
          {topMovers.gainer && (
            <button
              type="button"
              className="top-mover-card"
              data-testid="top-mover-gainer"
              data-symbol={topMovers.gainer.symbol}
              data-pct={topMovers.gainer.pct.toFixed(4)}
              onClick={() => navigate(`/stock/${topMovers.gainer!.symbol}`)}
            >
              <span className="top-mover-label">{locale === "zh" ? "今日领涨 ↗" : "Top mover ↗"}</span>
              <span className="top-mover-bottom">
                <span className="top-mover-sym">{topMovers.gainer.symbol}</span>
                <span className={`top-mover-pct ${topMovers.gainer.pct >= 0 ? "up" : "down"}`}>
                  {formatSignedPct(topMovers.gainer.pct)}
                </span>
              </span>
            </button>
          )}
          {topMovers.loser && (
            <button
              type="button"
              className="top-mover-card"
              data-testid="top-mover-loser"
              data-symbol={topMovers.loser.symbol}
              data-pct={topMovers.loser.pct.toFixed(4)}
              onClick={() => navigate(`/stock/${topMovers.loser!.symbol}`)}
            >
              <span className="top-mover-label">{locale === "zh" ? "今日领跌 ↗" : "Top mover ↗"}</span>
              <span className="top-mover-bottom">
                <span className="top-mover-sym">{topMovers.loser.symbol}</span>
                <span className={`top-mover-pct ${topMovers.loser.pct >= 0 ? "up" : "down"}`}>
                  {formatSignedPct(topMovers.loser.pct)}
                </span>
              </span>
            </button>
          )}
        </section>
      )}

      <section className="positions-section" ref={positionsRef}>
        <div className="section-head">
          <h2>{t.stocksAndEtfs}</h2>
          <button
            type="button"
            className="icon-circle-btn"
            data-testid="display-btn"
            onClick={() => setDisplayOpen(true)}
            aria-label={t.displayData}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
              <path d="M4 6h16" />
              <path d="M4 12h16" />
              <path d="M4 18h16" />
              <circle cx="9" cy="6" r="2" fill="var(--bg)" />
              <circle cx="15" cy="12" r="2" fill="var(--bg)" />
              <circle cx="10" cy="18" r="2" fill="var(--bg)" />
            </svg>
          </button>
        </div>

        <div className="search-wrap">
          <input
            ref={searchInputRef}
            type="search"
            className="search-input"
            data-testid="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
            aria-label={t.searchPlaceholder}
          />
        </div>

        {sortedHoldings.length === 0 ? (
          <p className="empty-state">{t.noMatches}</p>
        ) : (
          <ul className="holdings-list">
            {sortedHoldings.map((item) => {
              const { holding, quote } = item;
              const qtyLabel =
                locale === "zh"
                  ? `${formatShares(holding.quantity)} ${t.sharesUnit}`
                  : `${formatShares(holding.quantity)} ${
                      holding.quantity === 1 ? t.shareUnit : t.sharesUnit
                    }`;
              return (
                <li key={holding.symbol} data-testid="holding-row" data-symbol={holding.symbol}>
                  <button
                    type="button"
                    className="holding-row-btn"
                    onClick={() => navigate(`/stock/${holding.symbol}`)}
                  >
                    <div className="holding-meta">
                      <span className="holding-sym">{holding.symbol}</span>
                      <span className="holding-qty">{qtyLabel}</span>
                    </div>
                    <div className="holding-spark">
                      <Sparkline quote={quote} bars={bars1D[holding.symbol] || []} />
                    </div>
                    <div className="holding-pill">{renderPill(item)}</div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <DisplaySheet
        open={displayOpen}
        locale={locale}
        metric={metric}
        onSelect={onMetricChange}
        onClose={() => setDisplayOpen(false)}
      />

      <BottomNav active={activeNav} locale={locale} onSelect={handleNav} />
    </div>
  );
};
