"use client";

import { useEffect, useState } from "react";

const BASE = 16;

function read(): number {
  const px = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(px) && px > 0 ? px : BASE;
}

/**
 * The root text size in px (Settings, Display writes it on <html>), so
 * widths set in px can follow it. Watches only while `enabled`; otherwise
 * it is 16 and attaches nothing.
 */
export function useRootFontPx(enabled: boolean): number {
  const [px, setPx] = useState(BASE);
  useEffect(() => {
    if (!enabled) return;
    const update = () => setPx(read());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
    return () => observer.disconnect();
  }, [enabled]);
  return enabled ? px : BASE;
}
