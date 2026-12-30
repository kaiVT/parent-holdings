import type { RangeKey } from "../data/i18n";
import type { ChartSeries } from "./chartMath";
import type { PriceBar, Quote } from "./market";

export type BenchmarkPref = "none" | "SPY" | "QQQ";
export type BenchmarkSymbol = "SPY" | "QQQ";

export interface BenchmarkPoint {
  t: number;
  xFrac: number;
  /** Benchmark return scaled into the portfolio's dollar coordinate space. */
  value: number;
  /** Cumulative benchmark return percentage since series start (e.g. 4.2 means +4.2%). */
  pct: number;
}

export interface BenchmarkOverlay {
  symbol: BenchmarkSymbol;
  points: BenchmarkPoint[];
  finalPct: number;
  portfolioPct: number;
  /** portfolioPct - finalPct (positive means beating benchmark). */
  deltaPct: number;
}

function findBarAtOrBefore(sorted: PriceBar[], targetT: number): PriceBar | null {
  if (sorted.length === 0) return null;
  let lo = 0;
  let hi = sorted.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].t <= targetT) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? sorted[best] : sorted[0];
}

/**
 * Aligns a benchmark ticker (SPY / QQQ) onto the portfolio's exact ChartSeries timeline
 * and scales its % return into the portfolio's dollar space so both curves start at 0%.
 */
export function buildBenchmarkOverlay(
  series: ChartSeries | null,
  symbol: BenchmarkSymbol,
  range: RangeKey,
  bars: PriceBar[] | undefined,
  quote: Quote | undefined,
  dailyCloses?: PriceBar[] | undefined
): BenchmarkOverlay | null {
  if (!series || series.points.length < 2 || !(series.baseline > 0)) return null;
  if (!bars || bars.length < 2) return null;

  const sorted = [...bars].filter((b) => b.close > 0 && Number.isFinite(b.t)).sort((a, b) => a.t - b.t);
  if (sorted.length < 2) return null;

  const startT = series.points[0].t;
  let benchBaseline = 0;

  if (range === "1D" && series.isPreMarket && quote && quote.last > 0) {
    benchBaseline = quote.last;
  } else if (range === "1D" && quote && quote.previousClose > 0) {
    benchBaseline = quote.previousClose;
  } else if (range === "1W" && dailyCloses && dailyCloses.length > 0) {
    const dcSorted = [...dailyCloses].filter((b) => b.close > 0).sort((a, b) => a.t - b.t);
    const refBar = findBarAtOrBefore(dcSorted, startT);
    benchBaseline = refBar?.close ?? 0;
  }

  if (!(benchBaseline > 0)) {
    const refBar = findBarAtOrBefore(sorted, startT);
    benchBaseline = refBar?.close ?? 0;
  }
  if (!(benchBaseline > 0)) return null;

  // Map each portfolio point to the latest known benchmark close at/before that timestamp.
  let idx = 0;
  const points: BenchmarkPoint[] = [];
  for (const pt of series.points) {
    while (idx + 1 < sorted.length && sorted[idx + 1].t <= pt.t) {
      idx++;
    }
    const benchPrice = sorted[idx].t <= pt.t ? sorted[idx].close : benchBaseline;
    const ret = (benchPrice - benchBaseline) / benchBaseline;
    points.push({
      t: pt.t,
      xFrac: pt.xFrac,
      value: series.baseline * (1 + ret),
      pct: ret * 100,
    });
  }

  // Anchor the final point to the live quote when available so headline delta matches accurately.
  const finalPrice =
    range === "1D" && series.isPreMarket && quote
      ? quote.extPrice && quote.extPrice > 0
        ? quote.extPrice
        : quote.last > 0
        ? quote.last
        : sorted[sorted.length - 1].close
      : quote && quote.last > 0
      ? quote.last
      : sorted[sorted.length - 1].close;
  const finalRet = (finalPrice - benchBaseline) / benchBaseline;
  if (points.length > 0 && Number.isFinite(finalRet)) {
    const lastIdx = points.length - 1;
    points[lastIdx] = {
      ...points[lastIdx],
      value: series.baseline * (1 + finalRet),
      pct: finalRet * 100,
    };
  }

  const finalPct = points[points.length - 1].pct;
  const portfolioPct = series.baseline > 0 ? ((series.currentValue - series.baseline) / series.baseline) * 100 : 0;

  return {
    symbol,
    points,
    finalPct,
    portfolioPct,
    deltaPct: portfolioPct - finalPct,
  };
}
