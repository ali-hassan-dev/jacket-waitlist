import { useCallback, useEffect, useState } from "react";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Calls our server. A failed call always becomes an error with a sentence a person can read. */
export async function api<T>(path: string, method: "GET" | "POST" = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError("No connection. Check your internet and try again.", 0);
  }
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new ApiError(data.error ?? "The server had a problem. Please try again.", response.status);
  return data as T;
}

/** Loads data again every few seconds. "clockGap" is how far this computer's clock is from the server's. */
export function useLive<T extends { now: string }>(path: string, everyMs: number, isFinal?: (data: T) => boolean) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [clockGap, setClockGap] = useState(0);
  const reload = useCallback(async () => {
    try {
      const fresh = await api<T>(path);
      setData(fresh);
      setClockGap(Date.parse(fresh.now) - Date.now());
      setError(null);
    } catch (problem) {
      setError(problem as ApiError);
    }
  }, [path]);
  const stopped = error?.status === 401 || error?.status === 404 || (data !== null && isFinal?.(data) === true);
  useEffect(() => {
    if (stopped) return;
    const first = setTimeout(() => void reload(), 0);
    const timer = setInterval(() => void reload(), everyMs);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [reload, everyMs, stopped]);
  return { data, error, clockGap, reload };
}

/** Whole seconds left, rounded down, so the page never promises more time than there is (not 30:01). */
export const secondsLeft = (until: string, serverNow: number) => Math.max(0, Math.floor((Date.parse(until) - serverNow) / 1000));

/** Seconds left on a hold, by the server's clock. */
export function useSecondsLeft(until: string | null, clockGap: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return until ? secondsLeft(until, now + clockGap) : 0;
}

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
export const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
