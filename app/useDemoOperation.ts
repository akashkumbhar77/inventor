import { useRef, useState } from "react";
import { DemoApiError } from "../src/demo/client.js";
import { postDemoOperation, type DemoOperationPath } from "../src/demo/operations-client.js";
import type { DemoProduct } from "../src/demo/store.js";

export interface OperationFeedback {
  tone: "success" | "error";
  message: string;
}

export type RunOperation = <T>(path: DemoOperationPath, body: object, describe: (result: T) => string) => Promise<T | null>;

/**
 * Runs one demo operation at a time. An uncertain failure keeps its operation ID,
 * so retrying the identical request completes it at most once on the server.
 */
export function useDemoOperation(generation: string | null, onApplied: (generation: string, products: DemoProduct[]) => void, onReset: () => void) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<OperationFeedback | null>(null);
  const inFlight = useRef(false);
  const uncertain = useRef<{ key: string; operationId: string } | null>(null);

  const run: RunOperation = async (path, body, describe) => {
    if (!generation || inFlight.current) return null;
    const key = `${path}:${JSON.stringify(body)}`;
    const operationId = uncertain.current?.key === key ? uncertain.current.operationId : crypto.randomUUID();
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const response = await postDemoOperation(path, { ...body, generation, operationId });
      uncertain.current = null;
      onApplied(response.generation, response.products);
      const result = response.result as Parameters<typeof describe>[0];
      setFeedback({ tone: "success", message: describe(result) });
      return result;
    } catch (error) {
      const apiError = error instanceof DemoApiError ? error : null;
      uncertain.current = apiError?.definitive ? null : { key, operationId };
      setFeedback({ tone: "error", message: error instanceof Error ? error.message : "Could not complete the demo action." });
      if (apiError?.demoReset) onReset();
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return { run, busy, feedback, clearFeedback: () => setFeedback(null), forget: () => { uncertain.current = null; } };
}
