import React, { useEffect, useState } from "react";
import type { BaseHolding } from "../data/holdings";
import { COPY, type Locale } from "../data/i18n";
import { formatMoney, formatShares } from "../lib/chartMath";
import { blockFollowupTaps } from "../lib/confirmGuard";
import { LimitFields, LimitNote, LimitPricingContext, PriceModeToggle, limitValid, type PriceMode } from "./LimitControls";
import { tooLargeInput, validInputStr } from "../lib/limitOrders";

export type EditMode = "add" | "reduce";

interface Props {
  open: boolean;
  mode: EditMode;
  holding: BaseHolding;
  currentPrice: number;
  locale: Locale;
  onConfirm: (nextQty: number, nextAvg: number) => void;
  onClose: () => void;
  /** Places a simulated limit buy (add mode only). */
  onPlaceLimit?: (targetPrice: number, shares: number) => void;
}

export const EditPositionSheet: React.FC<Props> = ({
  open,
  mode,
  holding,
  currentPrice,
  locale,
  onConfirm,
  onClose,
  onPlaceLimit,
}) => {
  const priceAtPlacement = React.useContext(LimitPricingContext);
  const [sharesStr, setSharesStr] = useState("");
  const [priceStr, setPriceStr] = useState("");
  const [step, setStep] = useState<"input" | "review">("input");
  const [error, setError] = useState("");
  const [priceMode, setPriceMode] = useState<PriceMode>("market");
  const [targetStr, setTargetStr] = useState("");
  const [limitSharesStr, setLimitSharesStr] = useState("");
  const [limitTouched, setLimitTouched] = useState({ target: false, shares: false });

  useEffect(() => {
    if (open) {
      setSharesStr("");
      setPriceStr(currentPrice > 0 ? currentPrice.toFixed(2) : "");
      setStep("input");
      setError("");
      setPriceMode("market");
      setTargetStr("");
      setLimitSharesStr("");
      setLimitTouched({ target: false, shares: false });
    }
  }, [open, mode, holding.symbol, currentPrice]);

  if (!open) return null;

  const t = COPY[locale];
  const title = mode === "add" ? t.addTitle(holding.symbol) : t.reduceTitle(holding.symbol);

  const deltaShares = Number(sharesStr);
  const txPrice = Number(priceStr);

  // Reducing an existing position must remain possible regardless of its size.
  const editTooLarge = mode === "add" && (tooLargeInput(sharesStr) || tooLargeInput(priceStr));
  const canReview =
    sharesStr.trim() !== "" &&
    priceStr.trim() !== "" &&
    Number.isFinite(deltaShares) &&
    deltaShares > 0 &&
    Number.isFinite(txPrice) &&
    txPrice > 0 &&
    !editTooLarge;

  // Shares are shown with at most 4 decimals, so typing the shown amount means "all of it".
  const isFullReduce =
    mode === "reduce" && deltaShares > 0 && formatShares(deltaShares) === formatShares(holding.quantity);

  let nextQty = holding.quantity;
  let nextAvg = holding.averagePrice;

  if (canReview) {
    if (mode === "add") {
      nextQty = holding.quantity + deltaShares;
      nextAvg =
        (holding.quantity * holding.averagePrice + deltaShares * txPrice) / nextQty;
    } else {
      nextQty = isFullReduce ? 0 : Math.max(0, holding.quantity - deltaShares);
      nextAvg = nextQty > 1e-8 ? holding.averagePrice : 0;
    }
  }

  const handleReview = () => {
    if (editTooLarge) {
      setError(t.inputTooLarge);
      return;
    }
    if (!Number.isFinite(deltaShares) || deltaShares <= 0) {
      setError(t.errPositiveShares);
      return;
    }
    if (!Number.isFinite(txPrice) || txPrice <= 0) {
      setError(t.errPositivePrice);
      return;
    }
    if (mode === "reduce" && !isFullReduce && deltaShares > holding.quantity + 1e-8) {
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
          {mode === "add" && onPlaceLimit && currentPrice > 0 && (
            <span className="limit-current">{t.currentPriceValue(formatMoney(currentPrice))}</span>
          )}
        </div>

        {step === "input" && mode === "add" && onPlaceLimit && (
          <PriceModeToggle mode={priceMode} locale={locale} onChange={setPriceMode} />
        )}

        {step === "input" && mode === "add" && priceMode === "limit" && onPlaceLimit ? (
          <div className="edit-form limit-form">
            <LimitFields
              locale={locale}
              targetStr={targetStr}
              sharesStr={limitSharesStr}
              onTarget={(v) => {
                setTargetStr(v);
                setLimitTouched((p) => ({ ...p, target: true }));
              }}
              onShares={(v) => {
                setLimitSharesStr(v);
                setLimitTouched((p) => ({ ...p, shares: true }));
              }}
              targetHint={limitTouched.target && !validInputStr(targetStr)}
              sharesHint={limitTouched.shares && !validInputStr(limitSharesStr)}
              idPrefix="limit"
              executionPrice={priceAtPlacement(holding.symbol)}
            />
            <div className="sheet-actions">
              <button type="button" className="btn-secondary" onClick={onClose}>
                {t.cancel}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  if (!limitValid(targetStr, limitSharesStr)) {
                    setLimitTouched({ target: true, shares: true });
                    return;
                  }
                  blockFollowupTaps();
                  onPlaceLimit(Number(targetStr), Number(limitSharesStr));
                  onClose();
                }}
                data-testid="limit-place-btn"
              >
                {t.limitConfirm}
              </button>
            </div>
            <LimitNote locale={locale} />
          </div>
        ) : step === "input" ? (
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
            {editTooLarge && <p className="field-error" data-testid="edit-too-large">{t.inputTooLarge}</p>}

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
                  blockFollowupTaps();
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
