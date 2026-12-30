import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { COPY, type Locale, type RangeKey } from "../data/i18n";
import { formatMinuteOfDay } from "../lib/session";
import {
  buildAxisTicks,
  formatEtTimestamp,
  formatMoney,
  formatSignedPct,
  type ChartPoint,
  type ChartSeries,
} from "../lib/chartMath";
import type { BenchmarkOverlay } from "../lib/benchmark";

interface Props {
  series: ChartSeries | null;
  range: RangeKey;
  locale: Locale;
  loading?: boolean;
  compact?: boolean;
  showLiveDot?: boolean;
  animationKey?: string;
  benchmark?: BenchmarkOverlay | null;
  onScrub: (point: ChartPoint | null) => void;
}

const VB_W = 350;
const VB_H = 176;
// Room for the one-line date/price bubble, so it never covers the curve.
const PAD_TOP = 24;
const PAD_BOT = 12;

export const InteractiveChart: React.FC<Props> = ({
  series,
  range,
  locale,
  loading,
  compact = false,
  showLiveDot = true,
  animationKey,
  benchmark = null,
  onScrub,
}) => {
  const vbH = compact ? 128 : VB_H;
  const gradId = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // The skeleton renders first, so track the real chart node and bind touch handlers when it appears.
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null);
  const attachWrap = useCallback((node: HTMLDivElement | null) => {
    wrapRef.current = node;
    setWrapEl(node);
  }, []);
  const [scrubIdx, setScrubIdx] = useState<number | null>(null);
  const isMouseDraggingRef = useRef(false);
  const coordsRef = useRef<Array<{ x: number; y: number; point: ChartPoint }>>([]);
  const onScrubRef = useRef(onScrub);
  onScrubRef.current = onScrub;

  const t = COPY[locale];

  const findNearestIndex = (clientX: number): number => {
    const el = wrapRef.current;
    const list = coordsRef.current;
    if (!el || list.length === 0) return 0;
    const rect = el.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetX = relX * VB_W;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < list.length; i++) {
      const d = Math.abs(list[i].x - targetX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const updateScrub = (clientX: number) => {
    const list = coordsRef.current;
    if (list.length === 0) return;
    const idx = findNearestIndex(clientX);
    setScrubIdx(idx);
    onScrubRef.current(list[idx]?.point ?? null);
  };

  const clearScrub = () => {
    isMouseDraggingRef.current = false;
    setScrubIdx(null);
    onScrubRef.current(null);
  };

  // #2: Distinguish vertical page scroll from horizontal/long-press chart scrub
  useEffect(() => {
    const el = wrapEl;
    if (!el) return;

    let startX = 0;
    let startY = 0;
    let lock: "none" | "scroll" | "scrub" = "none";
    let longPressTimer: number | null = null;

    const cancelTimer = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      lock = "none";
      cancelTimer();
      longPressTimer = window.setTimeout(() => {
        if (lock === "none") {
          lock = "scrub";
          updateScrub(startX);
        }
      }, 220);
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = Math.abs(touch.clientX - startX);
      const dy = Math.abs(touch.clientY - startY);

      if (lock === "none") {
        if (dy > 8 && dy > dx * 1.15) {
          lock = "scroll";
          cancelTimer();
          return;
        }
        if (dx > 8 && dx > dy * 1.15) {
          lock = "scrub";
          cancelTimer();
        }
      }

      if (lock === "scrub") {
        if (e.cancelable) e.preventDefault();
        updateScrub(touch.clientX);
      }
    };

    const onTouchEnd = () => {
      cancelTimer();
      if (lock === "scrub") {
        setScrubIdx(null);
        onScrubRef.current(null);
      }
      lock = "none";
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      cancelTimer();
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [wrapEl]);

  if (!series || series.points.length === 0) {
    coordsRef.current = [];
    return (
      <div className="chart-block">
        <div className={`chart-wrap chart-skeleton${compact ? " compact" : ""}`} data-testid="chart-skeleton" aria-busy={loading ? "true" : "false"} />
        {range === "1D" && (
          <div className="chart-axis">
            <span>{t.axisOpen}</span>
            <span>{t.axisMid}</span>
            <span>{t.axisClose}</span>
          </div>
        )}
        {range !== "1D" && <div className="chart-axis chart-axis-ticks" aria-hidden="true" />}
      </div>
    );
  }

  const pts = series.points;
  const values = pts.map((p) => p.value);
  const benchPts = benchmark && benchmark.points.length >= 2 ? benchmark.points : null;
  const benchValues = benchPts ? benchPts.map((p) => p.value) : [];
  const minVal = Math.min(...values, ...benchValues, series.baseline);
  const maxVal = Math.max(...values, ...benchValues, series.baseline);
  const span = maxVal - minVal || Math.max(Math.abs(maxVal) * 0.01, 1);

  const toX = (xFrac: number) => Math.max(0, Math.min(VB_W, xFrac * VB_W));
  const toY = (v: number) =>
    PAD_TOP + (1 - (v - minVal) / span) * (vbH - PAD_TOP - PAD_BOT);

  const coords = pts.map((p) => ({
    x: toX(p.xFrac),
    y: toY(p.value),
    point: p,
  }));
  coordsRef.current = coords;

  const benchCoords = benchPts
    ? benchPts.map((p) => ({ x: toX(p.xFrac), y: toY(p.value), pct: p.pct }))
    : null;
  const benchPath = benchCoords
    ? benchCoords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(2)},${c.y.toFixed(2)}`).join(" ")
    : "";
  const benchLast = benchCoords ? benchCoords[benchCoords.length - 1] : null;

  // One segment per trading session on 1W, a single segment everywhere else.
  const breaks = [0, ...(series.sessionStarts ?? []), coords.length];
  const segments = breaks
    .slice(0, -1)
    .map((start, i) => coords.slice(start, breaks[i + 1]))
    .filter((seg) => seg.length > 1);
  const toLine = (seg: typeof coords) =>
    seg.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(2)},${c.y.toFixed(2)}`).join(" ");
  // After-hours (#8): the grey part starts at the close; no fill under it.
  const hasExt = range === "1D" && series.extStart !== undefined && series.extStart < coords.length - 1;
  const extStart = hasExt ? (series.extStart as number) : -1;
  const regCoords = hasExt ? coords.slice(0, extStart + 1) : coords;
  const extCoords = hasExt ? coords.slice(extStart) : [];
  const linePath = hasExt ? toLine(regCoords) : segments.map(toLine).join(" ");
  const areaPath = hasExt
    ? `${toLine(regCoords)} L${regCoords[regCoords.length - 1].x.toFixed(2)},${vbH} L${regCoords[0].x.toFixed(2)},${vbH} Z`
    : segments
        .map((seg) => `${toLine(seg)} L${seg[seg.length - 1].x.toFixed(2)},${vbH} L${seg[0].x.toFixed(2)},${vbH} Z`)
        .join(" ");
  const extPath = hasExt ? toLine(extCoords) : "";
  const dividerX = hasExt ? toX(series.closeFrac ?? coords[extStart].point.xFrac) : 0;
  const isPreMarket = range === "1D" && Boolean(series.isPreMarket);
  const openDividerX = isPreMarket ? toX(series.openFrac ?? 0.34375) : 0;
  const extendedAxis = range === "1D" && !isPreMarket && series.axisEndMin !== undefined;

  const lastCoord = coords[coords.length - 1];
  const baselineY = toY(series.baseline);
  const ticks = range === "1D" ? [] : buildAxisTicks(series, locale);

  const isFlat = Math.abs(series.currentValue - series.baseline) < 1e-6;
  const strokeColor = isFlat ? "var(--muted)" : series.isUp ? "var(--up)" : "var(--down)";

  const handleMouseDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch") return;
    isMouseDraggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    updateScrub(e.clientX);
  };

  const handleMouseMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch" || !isMouseDraggingRef.current) return;
    updateScrub(e.clientX);
  };

  const activeCoord = scrubIdx !== null ? coords[scrubIdx] : null;
  const dotCoord = activeCoord || (showLiveDot ? lastCoord : null);

  return (
    <div
      className="chart-block"
      data-testid="interactive-chart"
      data-range={range}
      data-baseline={series.baseline.toFixed(4)}
      data-final-value={series.currentValue.toFixed(4)}
      data-point-count={String(pts.length)}
      data-first-t={String(pts[0]?.t ?? "")}
      data-last-t={String(pts[pts.length - 1]?.t ?? "")}
      data-stale-gap={series.staleGap ? "1" : "0"}
      data-min-value={Math.min(...values).toFixed(4)}
      data-max-value={Math.max(...values).toFixed(4)}
    >
      <div
        ref={attachWrap}
        className={`chart-wrap${compact ? " compact" : ""}`}
        onPointerDown={handleMouseDown}
        onPointerMove={handleMouseMove}
        onPointerUp={(e) => {
          if (e.pointerType !== "touch") clearScrub();
        }}
        onPointerCancel={(e) => {
          if (e.pointerType !== "touch") clearScrub();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType !== "touch" && isMouseDraggingRef.current) clearScrub();
        }}
      >
        <svg
          key={`${animationKey ?? "portfolio"}-${range}-${benchmark?.symbol ?? "none"}`}
          className="chart-svg chart-draw-in"
          viewBox={`0 0 ${VB_W} ${vbH}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`grad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={strokeColor} stopOpacity="0.16" />
              <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
            </linearGradient>
          </defs>

          <line
            x1="0"
            y1={baselineY.toFixed(2)}
            x2={VB_W}
            y2={baselineY.toFixed(2)}
            className="chart-baseline"
            strokeDasharray="2 3"
            strokeWidth="1"
          />

          <path d={areaPath} fill={`url(#grad-${gradId})`} />
          {benchPath && (
            <path
              d={benchPath}
              fill="none"
              className="chart-benchmark-line"
              data-testid="chart-benchmark-line"
              strokeWidth="1.6"
              strokeDasharray="4 3"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {hasExt && (
            <line
              x1={dividerX.toFixed(2)}
              y1="0"
              x2={dividerX.toFixed(2)}
              y2={vbH}
              className="chart-session-divider"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {isPreMarket && (
            <line
              x1={openDividerX.toFixed(2)}
              y1="0"
              x2={openDividerX.toFixed(2)}
              y2={vbH}
              className="chart-session-divider"
              strokeDasharray="3 3"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <path
            d={linePath}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />

          {hasExt && (
            <path
              d={extPath}
              fill="none"
              className="chart-extended-line"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}

          {activeCoord && (
            <line
              x1={activeCoord.x.toFixed(2)}
              y1="0"
              x2={activeCoord.x.toFixed(2)}
              y2={vbH}
              stroke={strokeColor}
              strokeOpacity="0.45"
              strokeWidth="1.2"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>

        {benchLast && benchmark && !activeCoord && (
          <div
            className="chart-benchmark-pill"
            data-testid="chart-benchmark-pill"
            style={{
              right: `${Math.max(0, 100 - (benchLast.x / VB_W) * 100).toFixed(1)}%`,
              top: `clamp(16px, ${((benchLast.y / vbH) * 100).toFixed(1)}%, calc(100% - 16px))`,
            }}
          >
            {benchmark.symbol}
          </div>
        )}

        {dotCoord && (
          <div
            className={`chart-dot${showLiveDot && !activeCoord ? " is-live" : ""}`}
            data-testid={showLiveDot && !activeCoord ? "chart-live-dot" : undefined}
            style={{
              left: `${(dotCoord.x / VB_W) * 100}%`,
              top: `${(dotCoord.y / vbH) * 100}%`,
              backgroundColor: hasExt && activeCoord && scrubIdx !== null && scrubIdx > extStart ? "var(--extended-line)" : strokeColor,
              ["--dot-color" as string]: hasExt && activeCoord && scrubIdx !== null && scrubIdx > extStart ? "var(--extended-line)" : strokeColor,
              boxShadow: isFlat
                ? "0 0 0 3px rgba(142, 142, 147, 0.18)"
                : series.isUp
                ? "0 0 0 3px rgba(0, 200, 5, 0.16)"
                : "0 0 0 3px rgba(234, 93, 43, 0.18)",
            }}
          />
        )}

        {activeCoord && (
          <div
            className={`chart-bubble${benchCoords && benchmark ? " has-bench" : ""}`}
            data-testid="chart-bubble"
            style={{
              left: `clamp(var(--bubble-half), ${((activeCoord.x / VB_W) * 100).toFixed(2)}%, calc(100% - var(--bubble-half)))`,
            }}
          >
            <span>{formatEtTimestamp(activeCoord.point.t, range, locale)}</span>
            <strong>{formatMoney(activeCoord.point.value)}</strong>
            {benchCoords && benchmark && scrubIdx !== null && benchCoords[scrubIdx] && (
              <em className="bubble-bench">
                {benchmark.symbol} {formatSignedPct(benchCoords[scrubIdx].pct)}
              </em>
            )}
          </div>
        )}
      </div>

      {range === "1D" && isPreMarket ? (
        <div className="chart-axis chart-axis-ticks chart-axis-extended" data-testid="chart-axis-1d">
          <span style={{ left: 0 }}>{formatMinuteOfDay(240, locale)}</span>
          <span
            style={{
              left: `${((series.openFrac ?? 0.34375) * 100).toFixed(2)}%`,
              transform: "translateX(-50%)",
            }}
          >
            {formatMinuteOfDay(570, locale)}
          </span>
          <span
            style={{
              left: `${((series.closeTickFrac ?? 0.75) * 100).toFixed(2)}%`,
              transform: "translateX(-50%)",
            }}
          >
            {formatMinuteOfDay(960, locale)}
          </span>
          <span style={{ right: 0 }}>{formatMinuteOfDay(1200, locale)}</span>
        </div>
      ) : range === "1D" && extendedAxis ? (
        <div className="chart-axis chart-axis-ticks chart-axis-extended" data-testid="chart-axis-1d">
          <span style={{ left: 0 }}>{t.axisOpen}</span>
          <span
            style={{
              left: `${((series.closeFrac ?? 0.619) * 100).toFixed(2)}%`,
              transform: "translateX(-50%)",
            }}
          >
            {formatMinuteOfDay(series.closeMin ?? 960, locale)}
          </span>
          <span style={{ right: 0 }}>{formatMinuteOfDay(series.axisEndMin ?? 1200, locale)}</span>
        </div>
      ) : range === "1D" ? (
        <div className="chart-axis" data-testid="chart-axis-1d">
          <span>{t.axisOpen}</span>
          <span>{series.closeMin !== undefined && series.closeMin !== 960 ? formatMinuteOfDay((570 + series.closeMin) / 2, locale) : t.axisMid}</span>
          <span>{series.closeMin !== undefined ? formatMinuteOfDay(series.closeMin, locale) : t.axisClose}</span>
        </div>
      ) : (
        <div className="chart-axis chart-axis-ticks" data-testid="chart-ticks">
          {ticks.map((tk) => (
            <span
              key={`${tk.label}-${tk.xFrac}`}
              style={
                tk.xFrac < 0.06
                  ? { left: 0 }
                  : tk.xFrac > 0.94
                  ? { right: 0 }
                  : { left: `${(tk.xFrac * 100).toFixed(2)}%`, transform: "translateX(-50%)" }
              }
            >
              {tk.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
