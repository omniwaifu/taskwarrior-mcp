import { AsyncLocalStorage } from "node:async_hooks";
import { OperationError } from "./operationResult.js";

// One request can involve many handlers and subprocesses. Do not interrupt a
// write mid-commit. Check the request signal before dispatching the next step.
const currentRequest = new AsyncLocalStorage<AbortSignal>();

export function checkCancellation(): void {
  if (currentRequest.getStore()?.aborted) {
    throw new OperationError("CANCELLED", "Request cancelled. Any earlier writes may have completed.");
  }
}

export function runRequest<T>(signal: AbortSignal | undefined, handler: () => Promise<T>): Promise<T> {
  if (!signal) return handler();
  return currentRequest.run(signal, () => {
    checkCancellation();
    return handler();
  });
}
