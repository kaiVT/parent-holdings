import React from "react";
import { COPY, type Locale } from "../data/i18n";

export type NavTab = "overview" | "positions" | "search";

interface Props {
  active: NavTab;
  locale: Locale;
  onSelect: (tab: NavTab) => void;
}

export const BottomNav: React.FC<Props> = ({ active, locale, onSelect }) => {
  const t = COPY[locale];
  return (
    <nav className="bottom-nav-wrap" aria-label="Primary">
      <div className="bottom-nav">
        <button
          type="button"
          className={`nav-btn ${active === "overview" ? "active" : ""}`}
          onClick={() => onSelect("overview")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 19V5" />
            <path d="M4 19h16" />
            <path d="M7 14l4-4 3 3 5-6" />
          </svg>
          <span>{t.navOverview}</span>
        </button>

        <button
          type="button"
          className={`nav-btn ${active === "positions" ? "active" : ""}`}
          onClick={() => onSelect("positions")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="4" y="4" width="16" height="16" rx="3" />
            <path d="M8 9h8" />
            <path d="M8 13h8" />
            <path d="M8 17h5" />
          </svg>
          <span>{t.navPositions}</span>
        </button>

        <button
          type="button"
          className={`nav-btn ${active === "search" ? "active" : ""}`}
          onClick={() => onSelect("search")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <span>{t.navSearch}</span>
        </button>
      </div>
    </nav>
  );
};
