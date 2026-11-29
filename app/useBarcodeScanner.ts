import { useEffect, useRef } from "react";
import { ScanDetector } from "../src/domain/barcode.js";

/**
 * Catches a keyboard-wedge scanner anywhere on the page: when focus is not in a text
 * field, a fast burst of keys ending in Enter is treated as one scanned code.
 * Fields marked `data-scan-input` handle their own Enter instead. Fields marked `data-scan-capture`
 * (money fields) still catch a scan: the code is reported with the field so its typed digits can be cleared.
 */
export function useBarcodeScanner(onScan: (code: string, field?: HTMLElement) => void, enabled: boolean) {
  const handler = useRef(onScan);
  useEffect(() => { handler.current = onScan; });
  useEffect(() => {
    if (!enabled) return;
    const detector = new ScanDetector();
    function listen(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const capture = target?.closest<HTMLElement>("[data-scan-capture]") ?? undefined;
      if ((!capture && target?.closest("input, textarea, select, [contenteditable='true']")) || event.ctrlKey || event.metaKey || event.altKey) return;
      const code = detector.feed(event.key, event.timeStamp);
      if (code) {
        event.preventDefault();
        handler.current(code, capture);
      }
    }
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [enabled]);
}
