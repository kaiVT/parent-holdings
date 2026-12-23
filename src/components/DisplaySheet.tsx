import React from "react";
import { COPY, METRICS, type Locale, type MetricKey } from "../data/i18n";

interface Props {
  open: boolean;
  locale: Locale;
  metric: MetricKey;
  onSelect: (m: MetricKey) => void;
  onClose: () => void;
}

export const DisplaySheet: React.FC<Props> = ({
  open,
  locale,
  metric,
  onSelect,
  onClose,
}) => {
  if (!open) return null;
  const t = COPY[locale];

  return (
    <div className="sheet-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={t.displayData} data-testid="display-sheet">
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <h3 className="sheet-title">{t.displayData}</h3>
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
