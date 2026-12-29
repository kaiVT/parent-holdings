import React from "react";
import type { PriceBar, Quote } from "../lib/market";
import { buildSparkline1D } from "../lib/chartMath";

interface Props {
  quote: Quote | undefined;
  bars: PriceBar[];
}

export const Sparkline: React.FC<Props> = ({ quote, bars }) => {
  const { points, baselineY, isUp } = buildSparkline1D(quote, bars);
  const stroke = isUp ? "var(--up)" : "var(--down)";
  // No valid bars for this row yet: leave the sparkline empty (same box, no flat line).
  const noData = !bars || bars.length === 0 || points.length <= 2 && points[0].y === 16 && points[points.length - 1].y === 16 && points[0].x === 0 && points[points.length - 1].x === 100;
  const path = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

  if (noData) {
    return <div className="spark-skeleton" data-testid="spark-skeleton" aria-hidden="true" />;
  }

  return (
    <svg className="spark-svg" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
      <line
        x1="0"
        y1={baselineY.toFixed(1)}
        x2="100"
        y2={baselineY.toFixed(1)}
        className="chart-baseline"
        strokeDasharray="1.5 2.5"
        strokeWidth="1"
      />
      <path
        d={path}
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
};
