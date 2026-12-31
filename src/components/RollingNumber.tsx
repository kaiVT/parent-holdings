import React, { useEffect, useMemo, useRef, useState } from "react";

interface Props {
  /** Formatted numeric display string, e.g. "$167,545.69" or "$141.35". */
  value: string;
  /** Disable rolling during chart scrub or initial loading so touch feedback stays instant. */
  animate?: boolean;
  className?: string;
}

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

/**
 * Tabular odometer-style rolling number inspired by modern iOS Liquid Glass kits.
 * Automatically disables motion when `animate` is false or `prefers-reduced-motion: reduce`.
 */
export const RollingNumber: React.FC<Props> = ({ value, animate = true, className }) => {
  const [reduceMotion, setReduceMotion] = useState(false);
  const prevRef = useRef(value);
  const [dir, setDir] = useState<"up" | "down" | null>(null);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    setReduceMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReduceMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = value;
    if (!animate || reduceMotion || prev === value) return;
    const pNum = Number(prev.replace(/[^0-9.-]/g, ""));
    const nNum = Number(value.replace(/[^0-9.-]/g, ""));
    if (Number.isFinite(pNum) && Number.isFinite(nNum) && Math.abs(nNum - pNum) > 1e-6) {
      setDir(nNum > pNum ? "up" : "down");
      const id = window.setTimeout(() => setDir(null), 460);
      return () => window.clearTimeout(id);
    }
  }, [value, animate, reduceMotion]);

  const chars = useMemo(() => value.split(""), [value]);

  if (!animate || reduceMotion) {
    return <span className={className}>{value}</span>;
  }

  return (
    <span
      className={`ph-roll${dir ? ` ph-roll-${dir}` : ""}${className ? ` ${className}` : ""}`}
      aria-label={value}
    >
      {chars.map((ch, idx) => {
        if (!/^\d$/.test(ch)) {
          return (
            <span key={`s-${idx}-${ch}`} className="ph-roll-sep" aria-hidden="true">
              {ch}
            </span>
          );
        }
        const digit = Number(ch);
        // Key from right so decimal digits keep stable column identity when total crosses powers of 10
        const colKey = `d-${chars.length - 1 - idx}`;
        return (
          <span key={colKey} className="ph-roll-col" aria-hidden="true">
            <span
              className="ph-roll-strip"
              style={{ transform: `translateY(${-digit * 10}%)` }}
            >
              {DIGITS.map((d) => (
                <span key={d} className="ph-roll-digit">
                  {d}
                </span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
};
