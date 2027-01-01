/**
 * 🔥 GLOBAL API ERROR HANDLER
 *
 * Use this wrapper around ALL API calls in your app
 * It catches UNAUTHORIZED errors and calls the central handler
 * (only when the device can actually reach the internet — the schoolapp
 * package throws UNAUTHORIZED on network failures too).
 */

import { isNetworkAvailable } from "./connectivity";

/**
 * Check if an error is an UNAUTHORIZED error from the package
 */
export const isUnauthorizedError = (error: any): boolean => {
  return error?.message === "UNAUTHORIZED";
};

/**
 * Wrap an async API call with automatic UNAUTHORIZED handling
 */
export async function withAuthErrorHandler<T>(
  fn: () => Promise<T>,
  onUnauthorized: () => void | Promise<void>
): Promise<T> {
  try {
    return await fn();
  } catch (error: any) {
    if (isUnauthorizedError(error)) {
      if (await isNetworkAvailable()) {
        console.warn("[API] UNAUTHORIZED caught - calling handler");
        await onUnauthorized();
      } else {
        console.warn("[API] UNAUTHORIZED while offline - keeping cached session");
      }
      throw error;
    }
    throw error;
  }
}

/**
 * React Query wrapper - use with useQuery
 */
export function withReactQueryAuthHandler<T>(
  fn: () => Promise<T>,
  onUnauthorized: () => void | Promise<void>
): () => Promise<T> {
  return async () => {
    try {
      return await fn();
    } catch (error: any) {
      if (isUnauthorizedError(error)) {
        if (await isNetworkAvailable()) {
          console.warn("[API] UNAUTHORIZED in React Query - calling handler");
          await onUnauthorized();
        } else {
          console.warn("[API] UNAUTHORIZED in React Query while offline - ignoring");
        }
      }
      throw error;
    }
  };
}