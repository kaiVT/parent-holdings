import React, { useEffect, useState } from "react";
import type { BaseHolding } from "../data/holdings";
import { COPY, type Locale } from "../data/i18n";
import { formatMoney, formatShares } from "../lib/chartMath";

export type EditMode = "add" | "reduce";

interface Props {
  open: boolean;
  mode: EditMode;
  holding: BaseHolding;
  currentPrice: number;
  locale: Locale;
  onLocaleChange: (loc: Locale) => void;
  onConfirm: (nextQty: number, nextAvg: number) => void;
  onClose: () => void;
}

export const EditPositionSheet: React.FC<Props> = ({
  open,
  mode,
  holding,
  currentPrice,
  locale,
  onLocaleChange,
  onConfirm,
  onClose,
}) => {
  const [sharesStr, setSharesStr] = useState("");
  const [priceStr, setPriceStr] = useState("");
  const [step, setStep] = useState<"input" | "review">("input");
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setSharesStr("");
      setPriceStr(currentPrice > 0 ? currentPrice.toFixed(2) : "");
      setStep("input");
      setError("");
    }
  }, [open, mode, holding.symbol, currentPrice]);

  if (!open) return null;

  const t = COPY[locale];
  const title = mode === "add" ? t.addTitle(holding.symbol) : t.reduceTitle(holding.symbol);

  const deltaShares = Number(sharesStr);
  const txPrice = Number(priceStr);

  const canReview =
    sharesStr.trim() !== "" &&
    priceStr.trim() !== "" &&
    Number.isFinite(deltaShares) &&
    deltaShares > 0 &&
    Number.isFinite(txPrice) &&
    txPrice > 0;

  let nextQty = holding.quantity;
  let nextAvg = holding.averagePrice;

  if (canReview) {
    if (mode === "add") {
      nextQty = holding.quantity + deltaShares;
      nextAvg =
        (holding.quantity * holding.averagePrice + deltaShares * txPrice) / nextQty;
    } else {
      nextQty = Math.max(0, holding.quantity - deltaShares);
      nextAvg = nextQty > 1e-8 ? holding.averagePrice : 0;
    }
  }

  const handleReview = () => {
    if (!Number.isFinite(deltaShares) || deltaShares <= 0) {
      setError(t.errPositiveShares);
      return;
    }
    if (!Number.isFinite(txPrice) || txPrice <= 0) {
      setError(t.errPositivePrice);
      return;
    }
    if (mode === "reduce" && deltaShares > holding.quantity + 1e-8) {
      setError(t.errExceedsShares(formatShares(holding.quantity)));
      return;
    }
    setError("");
    setStep("review");
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="sheet-panel edit-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="edit-sheet-header">
          <h3 className="edit-sheet-title">{title}</h3>
          <div className="lang-segment" role="group" aria-label="Language">
            <button
              type="button"
              className={locale === "en" ? "active" : ""}
              onClick={() => onLocaleChange("en")}
            >
              English
            </button>
            <button
              type="button"
              className={locale === "zh" ? "active" : ""}
              onClick={() => onLocaleChange("zh")}
            >
              中文
            </button>
          </div>
        </div>

        {step === "input" ? (
          <div className="edit-form">
            <label className="field-label">
              <span>{t.shares}</span>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                className="field-input"
                value={sharesStr}
                onChange={(e) => {
                  setSharesStr(e.target.value);
                  setError("");
                }}
                placeholder="0"
                data-testid="edit-shares-input"
              />
            </label>

            <label className="field-label">
              <span>{t.pricePerShare}</span>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                className="field-input"
                value={priceStr}
                onChange={(e) => {
                  setPriceStr(e.target.value);
                  setError("");
                }}
                placeholder="0.00"
                data-testid="edit-price-input"
              />
            </label>

            {error && <p className="field-error">{error}</p>}

            <div className="sheet-actions">
              <button type="button" className="btn-secondary" onClick={onClose}>
                {t.cancel}
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!canReview}
                onClick={handleReview}
                data-testid="edit-review-btn"
              >
                {t.review}
              </button>
            </div>
          </div>
        ) : (
          <div className="edit-review">
            <p className="review-line">
              {t.sharesChange(formatShares(holding.quantity), formatShares(nextQty))}
            </p>
            {nextQty > 1e-8 ? (
              <p className="review-line">
                {t.avgCostChange(formatMoney(holding.averagePrice), formatMoney(nextAvg))}
              </p>
            ) : (
              <p className="review-line review-warn">{t.positionRemoved}</p>
            )}

            <div className="sheet-actions">
              <button type="button" className="btn-secondary" onClick={() => setStep("input")}>
                {t.back}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  onConfirm(nextQty, nextAvg);
                  onClose();
                }}
                data-testid="edit-confirm-btn"
              >
                {t.confirm}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
