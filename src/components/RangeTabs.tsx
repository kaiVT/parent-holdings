import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { RANGES, type RangeKey } from "../data/i18n";

interface Props {
  range: RangeKey;
  onChange: (r: RangeKey) => void;
  variant?: "home" | "detail";
  ariaLabel: string;
}

export const RangeTabs: React.FC<Props> = ({
  range,
  onChange,
  variant = "home",
  ariaLabel,
}) => {
  const barRef = useRef<HTMLDivElement | null>(null);
  const spanRefs = useRef<Partial<Record<RangeKey, HTMLSpanElement | null>>>({});
  const [pill, setPill] = useState<{ left: number; width: number; top: number; height: number } | null>(null);
  const [ready, setReady] = useState(false);

  const measure = useCallback(() => {
    const bar = barRef.current;
    const activeSpan = spanRefs.current[range];
    if (!bar || !activeSpan) return;
    const barRect = bar.getBoundingClientRect();
    const spanRect = activeSpan.getBoundingClientRect();
    setPill({
      left: spanRect.left - barRect.left,
      width: spanRect.width,
      top: spanRect.top - barRect.top,
      height: spanRect.height,
    });
  }, [range]);

  useLayoutEffect(() => {
    measure();
    const id = window.requestAnimationFrame(() => setReady(true));
    return () => window.cancelAnimationFrame(id);
  }, [measure]);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [measure]);

  const barClass = variant === "home" ? "range-bar-v2" : "range-bar";
  const btnClass = variant === "home" ? "range-btn-v2" : "range-btn";
  const pillClass = variant === "home" ? "range-pill range-pill-v2" : "range-pill range-pill-detail";

  return (
    <div
      ref={barRef}
      className={`${barClass} range-bar-animated${pill ? " has-pill" : ""}`}
      role="tablist"
      aria-label={ariaLabel}
    >
      {pill && (
        <div
          className={`${pillClass}${ready ? " is-ready" : ""}`}
          data-testid="range-sliding-pill"
          aria-hidden="true"
          style={{
            width: `${pill.width}px`,
            height: `${pill.height}px`,
            transform: `translate3d(${pill.left}px, ${pill.top}px, 0)`,
          }}
        />
      )}
      {RANGES.map((r) => (
        <button
          key={r}
          type="button"
          role="tab"
          aria-selected={r === range}
          data-range-btn={r}
          className={`${btnClass}${r === range ? " active" : ""}`}
          onClick={() => onChange(r)}
        >
          <span
            ref={(el) => {
              spanRefs.current[r] = el;
            }}
          >
            {r}
          </span>
        </button>
      ))}
    </div>
  );
};
