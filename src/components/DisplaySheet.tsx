import React from "react";
import { COPY, METRICS, type Locale, type MetricKey } from "../data/i18n";
import type { ThemePref } from "../lib/storage";

interface Props {
  open: boolean;
  locale: Locale;
  metric: MetricKey;
  theme: ThemePref;
  onSelect: (m: MetricKey) => void;
  onThemeChange: (theme: ThemePref) => void;
  onClose: () => void;
}

export const DisplaySheet: React.FC<Props> = ({
  open,
  locale,
  metric,
  theme,
  onSelect,
  onThemeChange,
  onClose,
}) => {
  if (!open) return null;
  const t = COPY[locale];

  const themeOptions: Array<{ id: ThemePref; label: string }> = [
    { id: "system", label: t.themeSystem },
    { id: "light", label: t.themeLight },
    { id: "dark", label: t.themeDark },
  ];

  return (
    <div className="sheet-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={t.displayData}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <h3 className="sheet-title">{t.displayLabel}</h3>

        <div className="sheet-subtitle">{t.appearance}</div>
        <div className="theme-seg" role="radiogroup" aria-label={t.appearance}>
          {themeOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={theme === opt.id}
              data-theme-opt={opt.id}
              className={`theme-seg-btn${theme === opt.id ? " active" : ""}`}
              onClick={() => onThemeChange(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="sheet-subtitle">{t.displayData}</div>
        <div className="sheet-list">
          {METRICS.map((m) => {
            const active = m === metric;
            return (
              <button
                key={m}
                type="button"
                className="sheet-option"
                data-metric={m}
                onClick={() => {
                  onSelect(m);
                  onClose();
                }}
              >
                <span>{t.metricLabels[m]}</span>
                {active && (
                  <svg className="check-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 13l4 4L19 7" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
