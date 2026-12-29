import { useEffect, useRef, useState } from "react";

export type FlashDir = "up" | "down" | null;

/**
 * Emits "up" or "down" briefly when a live numeric value changes.
 * Skips initial hydration and can be paused (e.g. while scrubbing a chart).
 */
export function useValueFlash(value: number, active = true, durationMs = 650): FlashDir {
  const prevRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const [dir, setDir] = useState<FlashDir>(null);

  useEffect(() => {
    if (!active || !Number.isFinite(value) || value <= 0) return;
    const prev = prevRef.current;
    prevRef.current = value;
    if (prev === null || Math.abs(value - prev) < 1e-4) return;
    setDir(value > prev ? "up" : "down");
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setDir(null), durationMs);
  }, [value, active, durationMs]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  return dir;
}
