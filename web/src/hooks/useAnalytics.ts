import { useCallback, useEffect, useRef, useState } from "react";

export interface AnalyticsPayload {
  hourly24: number[];
  daily30: number[];
  totalToday: number;
  totalWeek: number;
  total30Days: number;
  timeSynced: boolean;
  // Raw visit timestamps (epoch seconds, UTC), oldest -> newest. Day/night
  // classification happens client-side against each timestamp's local
  // browser hour - the device's clock is NTP/UTC only, so this is the one
  // correct place to apply the viewer's own timezone.
  visitTimes: number[];
  dayStartHour: number;
  dayEndHour: number;
}

// Mirrors useDeviceConfigApi's URL handling - the HTTP API lives on the same
// host as the WS endpoint.
function toHttpBase(deviceUrl: string): string {
  return deviceUrl.replace(/^ws/, "http").replace(/\/ws\/?$/, "");
}

// Visit counts change rarely (once per occupancy session) - a slow poll is
// plenty, no need to ride the WS telemetry stream for this.
const POLL_MS = 60_000;

export function useAnalytics(deviceUrl: string) {
  const base = toHttpBase(deviceUrl);
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const inFlight = useRef(false);

  const fetchAnalytics = useCallback(async () => {
    // The ESP32 has only a handful of sockets shared with the WebSocket and
    // everything else; never stack a second request on a slow first one,
    // and never let one hang forever holding a socket open.
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const res = await fetch(`${base}/analytics`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as AnalyticsPayload;
      setData(json);
      setError(null);
    } catch {
      setError("Couldn't load usage data from the device");
    } finally {
      inFlight.current = false;
    }
  }, [base]);

  useEffect(() => {
    // Defer the first request so it doesn't compete with the WebSocket
    // connect and initial page-load requests for the device's sockets.
    const first = setTimeout(fetchAnalytics, 1500);
    const id = setInterval(() => {
      if (!document.hidden) fetchAnalytics(); // no polling from a background tab
    }, POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [fetchAnalytics]);

  return { data, error, refetch: fetchAnalytics };
}
