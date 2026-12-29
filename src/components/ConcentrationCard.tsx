import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { BaseHolding } from "../data/holdings";
import { COPY, type Locale } from "../data/i18n";
import { formatWeight } from "../lib/chartMath";

export interface EnrichedHoldingLite {
  holding: BaseHolding;
  equity: number;
  weightPct: number;
}

interface Props {
  holdings: EnrichedHoldingLite[];
  locale: Locale;
}

interface OverlapGroupDef {
  id: "sp500" | "chips" | "techAi" | "crypto";
  symbols: string[];
  color: string;
}

const OVERLAP_GROUPS: OverlapGroupDef[] = [
  { id: "sp500", symbols: ["VOO", "SPY"], color: "#5A77A8" },
  { id: "chips", symbols: ["SOXX", "SMH", "NVDA", "AVGO", "CRDO", "DRAM"], color: "#E59A1A" },
  { id: "techAi", symbols: ["QQQ", "MAGS", "GOOG", "TSLA", "CRWV", "ORCL"], color: "#14A69E" },
  { id: "crypto", symbols: ["BMNR", "CRCL", "GEMI", "HOOD"], color: "#7C6CF0" },
];

const TOP5_COLORS = ["#1C1C1E", "#3F3F46", "#52525B", "#71717A", "#A1A1AA"];
const COLLAPSED_KEY = "parent-holdings.overlapCollapsed.v1";

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export const ConcentrationCard: React.FC<Props> = ({ holdings, locale }) => {
  const navigate = useNavigate();
  const t = COPY[locale];
  const [collapsed, setCollapsed] = useState<boolean>(() => loadCollapsed());

  const toggle = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  };

  const analysis = useMemo(() => {
    const total = holdings.reduce((sum, h) => sum + (h.equity > 0 ? h.equity : 0), 0);
    if (total <= 0 || holdings.length === 0) return null;

    const sorted = [...holdings].sort((a, b) => b.equity - a.equity);
    const top5 = sorted.slice(0, 5);
    const top5Pct = top5.reduce((sum, h) => sum + h.weightPct, 0);

    const bySym = new Map(holdings.map((h) => [h.holding.symbol, h]));
    const overlaps = OVERLAP_GROUPS.map((def) => {
      const matched = def.symbols
        .map((sym) => bySym.get(sym))
        .filter((item): item is EnrichedHoldingLite => Boolean(item && item.equity > 0));
      const pct = matched.reduce((sum, item) => sum + item.weightPct, 0);
      return {
        id: def.id,
        color: def.color,
        symbols: matched.map((m) => m.holding.symbol),
        pct,
      };
    })
      .filter((g) => g.symbols.length >= 2 && g.pct >= 0.5)
      .sort((a, b) => b.pct - a.pct);

    const chipPct = overlaps.find((g) => g.id === "chips")?.pct ?? 0;
    const hasSp500Dup = (overlaps.find((g) => g.id === "sp500")?.symbols.length ?? 0) >= 2;

    const badge: { kind: "warn" | "ok"; text: string } =
      chipPct >= 18
        ? { kind: "warn", text: t.overlapBadgeChip }
        : top5Pct >= 60
        ? { kind: "warn", text: t.overlapBadgeTop5 }
        : { kind: "ok", text: t.overlapBadgeBalanced };

    const tip = hasSp500Dup
      ? t.overlapTipSp500
      : chipPct >= 18
      ? t.overlapTipChips(formatWeight(chipPct, 1))
      : t.overlapTipBalanced;

    return { top5, top5Pct, overlaps, badge, tip };
  }, [holdings, t]);

  if (!analysis) return null;

  const groupLabel = (id: OverlapGroupDef["id"]) => {
    switch (id) {
      case "sp500":
        return t.overlapSp500;
      case "chips":
        return t.overlapChips;
      case "techAi":
        return t.overlapTechAi;
      case "crypto":
        return t.overlapCrypto;
    }
  };

  return (
    <section className="conc-card" data-testid="concentration-card" aria-label={t.concentrationTitle}>
      <button
        type="button"
        className="conc-header-btn"
        aria-expanded={!collapsed}
        onClick={toggle}
        data-testid="concentration-toggle"
      >
        <div className="conc-title-wrap">
          <h2 className="conc-title">{t.concentrationTitle}</h2>
          <span className={`conc-badge ${analysis.badge.kind}`} data-testid="concentration-badge">
            {analysis.badge.text}
          </span>
        </div>
        <svg
          className={`conc-chevron${collapsed ? "" : " open"}`}
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {!collapsed && (
        <div className="conc-body">
          <div className="conc-top-row">
            <span className="conc-sub-lbl">{t.top5Holdings}</span>
            <span className="conc-top5-val" data-testid="concentration-top5">
              {formatWeight(analysis.top5Pct, 1)}
            </span>
          </div>

          <div className="conc-seg-bar" aria-hidden="true">
            {analysis.top5.map((item, i) => (
              <div
                key={item.holding.symbol}
                className="conc-seg"
                style={{
                  width: `${Math.max(1.5, item.weightPct)}%`,
                  backgroundColor: TOP5_COLORS[i] ?? "#A1A1AA",
                }}
              />
            ))}
          </div>

          <div className="conc-top5-chips">
            {analysis.top5.map((item) => (
              <button
                key={item.holding.symbol}
                type="button"
                className="conc-chip"
                onClick={() => {
                  try {
                    sessionStorage.setItem("ph_home_scroll_y", String(window.scrollY));
                  } catch {}
                  navigate(`/stock/${item.holding.symbol}`);
                }}
              >
                <span className="conc-chip-sym">{item.holding.symbol}</span>
                <span className="conc-chip-pct">{formatWeight(item.weightPct, 1)}</span>
              </button>
            ))}
          </div>

          {analysis.overlaps.length > 0 && (
            <div className="conc-overlaps">
              <div className="conc-section-lbl">{t.detectedOverlaps}</div>
              {analysis.overlaps.map((group) => (
                <div className="conc-overlap-row" key={group.id} data-testid={`overlap-${group.id}`}>
                  <div className="conc-overlap-left">
                    <div className="conc-overlap-name">{groupLabel(group.id)}</div>
                    <div className="conc-overlap-syms">{group.symbols.join(" + ")}</div>
                  </div>
                  <div className="conc-overlap-right">
                    <div className="conc-overlap-pct">{formatWeight(group.pct, 1)}</div>
                    <div className="conc-overlap-track">
                      <div
                        className="conc-overlap-fill"
                        style={{
                          width: `${Math.min(100, (group.pct / 45) * 100)}%`,
                          backgroundColor: group.color,
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="conc-tip">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.3" />
              <path d="M8 7.2V11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              <circle cx="8" cy="4.9" r="0.8" fill="currentColor" />
            </svg>
            <span>{analysis.tip}</span>
          </div>
        </div>
      )}
    </section>
  );
};
