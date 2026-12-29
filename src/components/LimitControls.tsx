import React from "react";
import { COPY, type Locale } from "../data/i18n";
import { formatMoney, formatShares } from "../lib/chartMath";
import type { LimitFill, LimitOrder } from "../lib/storage";
import type { SymbolLookup } from "../lib/market";
import { MAX_INPUT, tooLargeInput, validInputStr } from "../lib/limitOrders";

export const LimitPricingContext = React.createContext<
  (symbol: string, lookup?: SymbolLookup) => number | null
>(() => null);

export type PriceMode = "market" | "limit";

export const PriceModeToggle: React.FC<{
  mode: PriceMode;
  locale: Locale;
  onChange: (mode: PriceMode) => void;
}> = ({ mode, locale, onChange }) => {
  const t = COPY[locale];
  return (
    <div className="limit-seg" role="tablist" data-testid="price-mode-toggle">
      <button
        type="button"
        role="tab"
        aria-selected={mode === "market"}
        className={mode === "market" ? "on" : ""}
        onClick={() => onChange("market")}
        data-testid="price-mode-market"
      >
        {t.limitMarket}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === "limit"}
        className={mode === "limit" ? "on" : ""}
        onClick={() => onChange("limit")}
        data-testid="price-mode-limit"
      >
        {t.limitLimit}
      </button>
    </div>
  );
};

/** Target price + shares, side by side, with the estimated cost underneath. */
export const LimitFields: React.FC<{
  locale: Locale;
  targetStr: string;
  sharesStr: string;
  onTarget: (v: string) => void;
  onShares: (v: string) => void;
  targetHint: boolean;
  sharesHint: boolean;
  idPrefix: string;
  executionPrice?: number | null;
}> = ({ locale, targetStr, sharesStr, onTarget, onShares, targetHint, sharesHint, idPrefix, executionPrice }) => {
  const t = COPY[locale];
  const target = Number(targetStr);
  const shares = Number(sharesStr);
  const ok = limitValid(targetStr, sharesStr);
  const immediate =
    validInputStr(targetStr) && executionPrice != null && executionPrice > 0 && executionPrice <= target;
  return (
    <>
      <div className="limit-fields">
        <label className="field-label">
          <span>{t.limitTarget}</span>
          <span className="add-inputwrap">
            <span className="add-currency">$</span>
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min="0" max={MAX_INPUT}
              className="field-input add-dollar"
              value={targetStr}
              onChange={(e) => onTarget(e.target.value)}
              placeholder="0.00"
              aria-invalid={targetHint}
              data-testid={idPrefix + "-target"}
            />
          </span>
          {targetHint && (
            <span className="field-error" data-testid={idPrefix + "-target-error"}>
              {tooLargeInput(targetStr) ? t.inputTooLarge : t.limitTargetHint}
            </span>
          )}
        </label>
        <label className="field-label">
          <span>{t.shares}</span>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0" max={MAX_INPUT}
            className="field-input"
            value={sharesStr}
            onChange={(e) => onShares(e.target.value)}
            placeholder="0"
            aria-invalid={sharesHint}
            data-testid={idPrefix + "-shares"}
          />
          {sharesHint && (
            <span className="field-error" data-testid={idPrefix + "-shares-error"}>
              {tooLargeInput(sharesStr) ? t.inputTooLarge : t.addSharesHint}
            </span>
          )}
        </label>
      </div>
      <div className="add-total">
        <span>{t.limitEstCost}</span>
        <strong data-testid={idPrefix + "-est"}>
          {formatMoney(ok ? (immediate ? executionPrice! : target) * shares : 0)}
        </strong>
      </div>
      {immediate && (
        <p className="limit-marketable" data-testid={idPrefix + "-marketable"}>
          {t.limitMarketable(formatMoney(executionPrice!))}
        </p>
      )}
    </>
  );
};

export const LimitNote: React.FC<{ locale: Locale }> = ({ locale }) => {
  const t = COPY[locale];
  return (
    <p className="limit-note">
      {t.limitNote}
      <br />
      {t.limitNoteLocal}
    </p>
  );
};

export function limitValid(targetStr: string, sharesStr: string): boolean {
  return validInputStr(targetStr) && validInputStr(sharesStr);
}

export const LimitOrdersSheet: React.FC<{
  open: boolean;
  locale: Locale;
  orders: LimitOrder[];
  heldSymbols: Set<string>;
  prices: Record<string, number>;
  onCancel: (id: string) => void;
  onClose: () => void;
}> = ({ open, locale, orders, heldSymbols, prices, onCancel, onClose }) => {
  if (!open) return null;
  const t = COPY[locale];
  return (
    <div className="sheet-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={t.limitOrdersTitle(orders.length)}>
      <div className="sheet-panel edit-sheet limit-orders-sheet" onClick={(e) => e.stopPropagation()} data-testid="limit-orders-sheet">
        <div className="sheet-handle" />
        <div className="edit-sheet-header">
          <h3 className="edit-sheet-title">{t.limitOrdersTitle(orders.length)}</h3>
        </div>
        <div className="limit-order-list">
          {orders.map((o) => {
            const price = prices[o.symbol];
            const sub = [
              price > 0 ? t.currentPriceValue(formatMoney(price)) : "",
              heldSymbols.has(o.symbol) ? "" : t.limitNotHeld,
            ].filter(Boolean);
            return (
              <div className="limit-order" key={o.id} data-testid="limit-order-row" data-symbol={o.symbol}>
                <div className="limit-order-text">
                  <div className="add-sym">{o.symbol}</div>
                  <div className="limit-order-main">{t.limitOrderLine(formatMoney(o.targetPrice), formatShares(o.shares))}</div>
                  {sub.length > 0 && <div className="limit-order-sub">{sub.join(" · ")}</div>}
                </div>
                <button type="button" className="limit-cancel" onClick={() => onCancel(o.id)} data-testid="limit-order-cancel">
                  {t.limitCancel}
                </button>
              </div>
            );
          })}
        </div>
        <p className="limit-note limit-note-list">{t.limitListNote}</p>
        <button type="button" className="btn-secondary add-cancel" onClick={onClose} data-testid="limit-orders-close">
          {t.limitClose}
        </button>
      </div>
    </div>
  );
};

export const LimitFillBanner: React.FC<{ fills: LimitFill[]; locale: Locale }> = ({ fills, locale }) => {
  if (!fills.length) return null;
  const t = COPY[locale];
  return (
    <div className="limit-fill-stack" role="status" data-testid="limit-fill-banner">
      {fills.map((f) => (
        <div className="limit-fill" key={f.id}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="m8.5 12.5 2.5 2.5 4.5-5" />
          </svg>
          <div>
            {t.limitFilled(f.symbol, formatShares(f.shares), formatMoney(f.price))}
            <small>{t.limitFilledHolding(formatShares(f.quantity), formatMoney(f.averagePrice))}</small>
          </div>
        </div>
      ))}
    </div>
  );
};
