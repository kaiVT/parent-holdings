import React from "react";
import { COPY, type Locale } from "../data/i18n";
import type { ThemePref } from "../lib/storage";

interface Props {
  open: boolean;
  locale: Locale;
  theme: ThemePref;
  onThemeChange: (theme: ThemePref) => void;
  onClose: () => void;
}

/** Theme-only sheet, opened by the sun icon on both the home and detail pages. */
export const ThemeSheet: React.FC<Props> = ({ open, locale, theme, onThemeChange, onClose }) => {
  if (!open) return null;
  const t = COPY[locale];
  const options: Array<{ id: ThemePref; label: string }> = [
    { id: "system", label: t.themeSystem },
    { id: "light", label: t.themeLight },
    { id: "dark", label: t.themeDark },
  ];

  return (
    <div className="sheet-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={t.appearance} data-testid="theme-sheet">
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <h3 className="sheet-title">{t.appearance}</h3>
        <div className="theme-seg" role="radiogroup" aria-label={t.appearance}>
          {options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={theme === opt.id}
              data-theme-opt={opt.id}
              className={`theme-seg-btn${theme === opt.id ? " active" : ""}`}
              onClick={() => {
                onThemeChange(opt.id);
                onClose();
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
