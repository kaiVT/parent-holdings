import React, { useEffect, useRef, useState } from "react";
import { COPY, type Locale } from "../data/i18n";
import { formatMoney, formatShares } from "../lib/chartMath";
import { lookupSymbol, type SymbolLookup } from "../lib/market";
import { blockFollowupTaps } from "../lib/confirmGuard";
import { LimitFields, LimitNote, LimitPricingContext, PriceModeToggle, limitValid, type PriceMode } from "./LimitControls";
import { tooLargeInput, validInputStr } from "../lib/limitOrders";

interface Props {
  open: boolean;
  locale: Locale;
  heldSymbols: Set<string>;
  onAdd: (symbol: string, shares: number, avgCost: number, name: string) => void;
  onClose: () => void;
  /** Places a simulated limit buy for a ticker that is not held. */
  onPlaceLimit?: (symbol: string, targetPrice: number, shares: number, name: string, lookup?: SymbolLookup) => void;
}

type Step = "search" | "input" | "review";
type SearchState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "found"; info: SymbolLookup }
  | { kind: "held"; symbol: string }
  | { kind: "notfound" }
  | { kind: "error" };

export const AddStockSheet: React.FC<Props> = ({ open, locale, heldSymbols, onAdd, onClose, onPlaceLimit }) => {
  const [step, setStep] = useState<Step>("search");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchState>({ kind: "idle" });
  const [picked, setPicked] = useState<SymbolLookup | null>(null);
  const [sharesStr, setSharesStr] = useState("");
  const [costStr, setCostStr] = useState("");
  const [touched, setTouched] = useState({ shares: false, cost: false });
  const [priceMode, setPriceMode] = useState<PriceMode>("market");
  const [targetStr, setTargetStr] = useState("");
  const [limitSharesStr, setLimitSharesStr] = useState("");
  const [limitTouched, setLimitTouched] = useState({ target: false, shares: false });
  const priceAtPlacement = React.useContext(LimitPricingContext);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const heldRef = useRef(heldSymbols);
  heldRef.current = heldSymbols;

  useEffect(() => {
    if (!open) return;
    setStep("search");
    setQuery("");
    setSearch({ kind: "idle" });
    setPicked(null);
    setSharesStr("");
    setCostStr("");
    setTouched({ shares: false, cost: false });
    setPriceMode("market");
    setTargetStr("");
    setLimitSharesStr("");
    setLimitTouched({ target: false, shares: false });
    const id = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(id);
  }, [open]);

  // Look the typed ticker up once typing pauses.
  useEffect(() => {
    if (!open || step !== "search") return;
    const sym = query.trim().toUpperCase();
    if (!sym) {
      setSearch({ kind: "idle" });
      return;
    }
    if (heldRef.current.has(sym)) {
      setSearch({ kind: "held", symbol: sym });
      return;
    }
    let cancelled = false;
    setSearch({ kind: "loading" });
    const id = window.setTimeout(() => {
      lookupSymbol(sym).then((res) => {
        if (cancelled) return;
        if (res.status === "found") {
          if (heldRef.current.has(res.info.symbol)) setSearch({ kind: "held", symbol: res.info.symbol });
          else setSearch({ kind: "found", info: res.info });
        } else if (res.status === "notfound") setSearch({ kind: "notfound" });
        else setSearch({ kind: "error" });
      });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [query, open, step]);

  if (!open) return null;

  const t = COPY[locale];

  const pick = (info: SymbolLookup) => {
    setPicked(info);
    setSharesStr("");
    setCostStr(info.last > 0 ? info.last.toFixed(2) : "");
    setTouched({ shares: false, cost: false });
    setStep("input");
  };

  const shares = Number(sharesStr);
  const cost = Number(costStr);
  const sharesOk = validInputStr(sharesStr);
  const costOk = validInputStr(costStr);
  const price = picked?.last ?? 0;
  const totalCost = sharesOk && costOk ? shares * cost : 0;
  const marketValue = sharesOk ? shares * price : 0;

  const showSharesHint = touched.shares && !sharesOk;
  const showCostHint = touched.cost && !costOk;

  const handlePreview = () => {
    if (!sharesOk || !costOk) {
      setTouched({ shares: true, cost: true });
      return;
    }
    setStep("review");
  };

  const nameLine = picked
    ? [picked.name, picked.exchange].filter(Boolean).join(" · ")
    : "";

  const selected = picked && (
    <div className="add-match add-selected">
      <div className="add-match-left">
        <div className="add-sym">{picked.symbol}</div>
        {nameLine && <div className="add-name">{nameLine}</div>}
      </div>
      <div className="add-price">
        {formatMoney(picked.last)}
        <small>{t.currentPrice}</small>
      </div>
    </div>
  );

  const title = step === "review" ? t.confirmAddStockTitle : t.addStockTitle;

  return (
    <div className="sheet-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="sheet-panel edit-sheet add-stock-sheet" onClick={(e) => e.stopPropagation()} data-testid="add-stock-sheet">
        <div className="sheet-handle" />
        <div className="edit-sheet-header">
          <h3 className="edit-sheet-title">{title}</h3>
        </div>

        {step === "search" && (
          <div className="add-search-step">
            <div className="add-search">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="7.5" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                ref={inputRef}
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                aria-label={t.searchTicker}
                placeholder={t.searchTicker}
                value={query}
                onChange={(e) => setQuery(e.target.value.toUpperCase())}
                data-testid="add-stock-search"
              />
              {query && (
                <button type="button" className="add-clear" onClick={() => { setQuery(""); inputRef.current?.focus(); }} aria-label={t.clearSearch}>
                  ×
                </button>
              )}
            </div>

            {search.kind === "found" && (
              <button
                type="button"
                className="add-match add-match-btn"
                onClick={() => pick(search.info)}
                data-testid="add-stock-match"
              >
                <div className="add-match-left">
                  <div className="add-sym">{search.info.symbol}</div>
                  {(search.info.name || search.info.exchange) && (
                    <div className="add-name">{[search.info.name, search.info.exchange].filter(Boolean).join(" · ")}</div>
                  )}
                </div>
                <div className="add-right">
                  <div className="add-price">
                    {formatMoney(search.info.last)}
                    <small>{t.currentPrice}</small>
                  </div>
                  <svg className="add-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m9 18 6-6-6-6" />
                  </svg>
                </div>
              </button>
            )}
            {search.kind === "held" && (
              <p className="add-msg" role="status" data-testid="add-stock-held">{t.alreadyHeld}</p>
            )}
            {search.kind === "notfound" && (
              <p className="add-msg" role="status" data-testid="add-stock-notfound">{t.symbolNotFound}</p>
            )}
            {search.kind === "error" && (
              <p className="add-msg" role="status" data-testid="add-stock-error">{t.lookupFailed}</p>
            )}

            <button type="button" className="btn-secondary add-cancel" onClick={onClose} data-testid="add-stock-cancel">
              {t.cancel}
            </button>
          </div>
        )}

        {step === "input" && picked && (
          <div className="edit-form">
            {selected}
            {onPlaceLimit && <PriceModeToggle mode={priceMode} locale={locale} onChange={setPriceMode} />}
            {onPlaceLimit && priceMode === "limit" ? (
              <>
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
                  idPrefix="add-limit"
                  executionPrice={priceAtPlacement(picked.symbol, picked)}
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
                      onPlaceLimit(picked.symbol, Number(targetStr), Number(limitSharesStr), picked.name, picked);
                      onClose();
                    }}
                    data-testid="add-limit-place-btn"
                  >
                    {t.limitConfirm}
                  </button>
                </div>
                <LimitNote locale={locale} />
              </>
            ) : (
            <>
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
                  setTouched((prev) => ({ ...prev, shares: true }));
                }}
                placeholder="0"
                onBlur={() => setTouched((prev) => ({ ...prev, shares: true }))}
                aria-invalid={showSharesHint}
                aria-describedby={showSharesHint ? "add-stock-shares-error" : undefined}
                data-testid="add-stock-shares"
              />
              {showSharesHint && (
                <span className="field-error" id="add-stock-shares-error" data-testid="add-stock-shares-error">
                  {tooLargeInput(sharesStr) ? t.inputTooLarge : t.addSharesHint}
                </span>
              )}
            </label>
            <label className="field-label">
              <span>{t.avgCostPerShare}</span>
              <span className="add-inputwrap">
                <span className="add-currency">$</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  min="0"
                  className="field-input add-dollar"
                  value={costStr}
                  onChange={(e) => {
                    setCostStr(e.target.value);
                    setTouched((prev) => ({ ...prev, cost: true }));
                  }}
                  placeholder="0.00"
                  onBlur={() => setTouched((prev) => ({ ...prev, cost: true }))}
                  aria-invalid={showCostHint}
                  aria-describedby={showCostHint ? "add-stock-cost-error" : undefined}
                  data-testid="add-stock-cost"
                />
              </span>
              {showCostHint && (
                <span className="field-error" id="add-stock-cost-error" data-testid="add-stock-cost-error">
                  {tooLargeInput(costStr) ? t.inputTooLarge : t.addCostHint}
                </span>
              )}
            </label>
            <div className="add-total">
              <span>{t.totalCost}</span>
              <strong data-testid="add-stock-total">{formatMoney(totalCost)}</strong>
            </div>

            <div className="sheet-actions">
              <button type="button" className="btn-secondary" onClick={onClose}>
                {t.cancel}
              </button>
              <div
                className="add-preview-wrap"
                onClick={() => {
                  if (!sharesOk || !costOk) handlePreview();
                }}
              >
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!sharesOk || !costOk}
                  onClick={handlePreview}
                  data-testid="add-stock-preview"
                >
                  {t.review}
                </button>
              </div>
            </div>
            <p className="add-note">{t.savedLocally}</p>
            </>
            )}
          </div>
        )}

        {step === "review" && picked && (
          <div className="add-review">
            {selected}
            <div className="add-reviewlist">
              <div className="add-reviewrow"><span>{t.shares}</span><strong>{t.sharesWithUnit(formatShares(shares))}</strong></div>
              <div className="add-reviewrow"><span>{t.avgCostPerShare}</span><strong>{formatMoney(cost)}</strong></div>
              <div className="add-reviewrow"><span>{t.totalCost}</span><strong>{formatMoney(totalCost)}</strong></div>
              <div className="add-reviewrow"><span>{t.currentMarketValue}</span><strong>{formatMoney(marketValue)}</strong></div>
            </div>
            <div className="sheet-actions">
              <button type="button" className="btn-secondary" onClick={() => setStep("input")} data-testid="add-stock-back">
                {t.back}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  blockFollowupTaps();
                  onAdd(picked.symbol, shares, cost, picked.name);
                  onClose();
                }}
                data-testid="add-stock-confirm"
              >
                {t.confirmAdd}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
