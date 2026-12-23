import React, { useId, useRef, useState } from "react";
import { COPY, type Locale, type RangeKey } from "../data/i18n";
import type { ChartPoint, ChartSeries } from "../lib/chartMath";

interface Props {
  series: ChartSeries | null;
  range: RangeKey;
  locale: Locale;
  loading?: boolean;
  compact?: boolean;
  onScrub: (point: ChartPoint | null) => void;
}

const VB_W = 350;
const VB_H = 176;
const PAD_TOP = 10;
const PAD_BOT = 12;

export const InteractiveChart: React.FC<Props> = ({
  series,
  range,
  locale,
  loading,
  compact = false,
  onScrub,
}) => {
  const vbH = compact ? 128 : VB_H;
  const gradId = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [scrubIdx, setScrubIdx] = useState<number | null>(null);
  const isDraggingRef = useRef(false);

  const t = COPY[locale];

  if (!series || series.points.length === 0) {
    return (
      <div className="chart-block">
        <div className={`chart-wrap chart-skeleton${compact ? " compact" : ""}`} aria-busy={loading ? "true" : "false"} />
        {range === "1D" && (
          <div className="chart-axis">
            <span>{t.axisOpen}</span>
            <span>{t.axisMid}</span>
            <span>{t.axisClose}</span>
          </div>
        )}
      </div>
    );
  }

  const pts = series.points;
  const values = pts.map((p) => p.value);
  const minVal = Math.min(...values, series.baseline);
  const maxVal = Math.max(...values, series.baseline);
  const span = maxVal - minVal || Math.max(Math.abs(maxVal) * 0.01, 1);

  const toX = (xFrac: number) => Math.max(0, Math.min(VB_W, xFrac * VB_W));
  const toY = (v: number) =>
    PAD_TOP + (1 - (v - minVal) / span) * (vbH - PAD_TOP - PAD_BOT);

  const coords = pts.map((p) => ({
    x: toX(p.xFrac),
    y: toY(p.value),
    point: p,
  }));

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(2)},${c.y.toFixed(2)}`)
    .join(" ");

  const firstCoord = coords[0];
  const lastCoord = coords[coords.length - 1];
  const baselineY = toY(series.baseline);

  const areaPath = `${linePath} L${lastCoord.x.toFixed(2)},${vbH} L${firstCoord.x.toFixed(
    2
  )},${vbH} Z`;

  const strokeColor = series.isUp ? "var(--up)" : "var(--down)";

  const findNearestIndex = (clientX: number): number => {
    const el = wrapRef.current;
    if (!el || coords.length === 0) return 0;
    const rect = el.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetX = relX * VB_W;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const d = Math.abs(coords[i].x - targetX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const updateScrub = (clientX: number) => {
    const idx = findNearestIndex(clientX);
    setScrubIdx(idx);
    onScrub(coords[idx]?.point ?? null);
  };

  const clearScrub = () => {
    isDraggingRef.current = false;
    setScrubIdx(null);
    onScrub(null);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    isDraggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    updateScrub(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current && e.pointerType === "touch") return;
    if (isDraggingRef.current || e.pointerType === "mouse") {
      if (isDraggingRef.current) {
        updateScrub(e.clientX);
      }
    }
  };

  const activeCoord = scrubIdx !== null ? coords[scrubIdx] : null;
  const dotCoord = activeCoord || lastCoord;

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
      data-max-gap-min={String(
        pts.reduce((max, p, i) => {
          if (i === 0) return 0;
          const gap = (p.t - pts[i - 1].t) / 60000;
          return gap > max ? gap : max;
        }, 0).toFixed(2)
      )}
      data-min-value={Math.min(...values).toFixed(4)}
      data-max-value={Math.max(...values).toFixed(4)}
    >
      <div
        ref={wrapRef}
        className={`chart-wrap${compact ? " compact" : ""}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={clearScrub}
        onPointerCancel={clearScrub}
        onPointerLeave={() => {
          if (isDraggingRef.current) clearScrub();
        }}
      >
        <svg
          className="chart-svg"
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
          <path
            d={linePath}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />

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

        <div
          className="chart-dot"
          style={{
            left: `${(dotCoord.x / VB_W) * 100}%`,
            top: `${(dotCoord.y / VB_H) * 100}%`,
            backgroundColor: strokeColor,
            boxShadow: series.isUp ? "0 0 0 3px rgba(0, 200, 5, 0.16)" : "0 0 0 3px rgba(234, 93, 43, 0.18)",
          }}
        />
      </div>

      {range === "1D" ? (
        <div className="chart-axis">
          <span>{t.axisOpen}</span>
          <span>{t.axisMid}</span>
          <span>{t.axisClose}</span>
        </div>
      ) : (
        <div className="chart-axis chart-axis-spacer" aria-hidden="true" />
      )}
    </div>
  );
};
