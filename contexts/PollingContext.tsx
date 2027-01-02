import * as BackgroundFetch from "expo-background-fetch";
import * as TaskManager from "expo-task-manager";
import createContextHook from "@nkzw/create-context-hook";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, AppStateStatus, Platform } from "react-native";
import { useNetInfo } from "@react-native-community/netinfo";
import * as Network from "expo-network";

import {
  getPollingSettings,
  pollAllEndpoints,
  pollEssentialEndpoints,
  resetFetchTimes,
  startForegroundService,
  stopForegroundService,
  isHistoricalRefreshDue,
  runHistoricalRefresh,
} from "../services/polling";
import { useAuth } from "./AuthContext";
import { runSinglePoll } from "@/services/pollExecutor";

const BACKGROUND_POLL_TASK = "background-poll-task";

/* -------------------------------------------------------------------------- */
/*                            BACKGROUND FETCH LOCK                            */
/* -------------------------------------------------------------------------- */

let backgroundPollRunning = false;

/* -------------------------------------------------------------------------- */
/*                            BACKGROUND FETCH TASK                            */
/* -------------------------------------------------------------------------- */

TaskManager.defineTask(BACKGROUND_POLL_TASK, async () => {
  if (backgroundPollRunning) {
    return BackgroundFetch.BackgroundFetchResult.NoData;
  }

  backgroundPollRunning = true;

  try {
    const netState = await Network.getNetworkStateAsync();

    if (netState.isInternetReachable !== true) {
      return BackgroundFetch.BackgroundFetchResult.NoData;
    }

    try {
      // For background tasks, we can use a lighter poll to be faster
      await runSinglePoll(() => pollEssentialEndpoints(true));

      // Opportunistically refresh historical data when its schedule is due.
      try {
        if (await isHistoricalRefreshDue()) {
          await runHistoricalRefresh();
        }
      } catch (e: any) {
        console.warn("[BackgroundFetch] Historical refresh skipped:", e?.message);
      }

      return BackgroundFetch.BackgroundFetchResult.NewData;
    } catch (e: any) {
      if (e.message === "UNAUTHORIZED") {
        console.log("[BackgroundFetch] Session expired - stopping background work");
        return BackgroundFetch.BackgroundFetchResult.NoData;
      }
      
      console.error("[BackgroundFetch] Error:", e);
      return BackgroundFetch.BackgroundFetchResult.Failed;
    }
  } catch (e) {
    console.error("[BackgroundFetch] Fatal:", e);
    return BackgroundFetch.BackgroundFetchResult.Failed;
  } finally {
    backgroundPollRunning = false;
  }
});

/* -------------------------------------------------------------------------- */
/*                              CONTEXT TYPES                                  */
/* -------------------------------------------------------------------------- */

interface PollingContextValue {
  isPolling: boolean;
  lastPollTime: number | null;
  startPolling: () => void;
  stopPolling: () => void;
  poll: (silent?: boolean) => Promise<void>;
}

/* -------------------------------------------------------------------------- */
/*                               CONTEXT HOOK                                  */
/* -------------------------------------------------------------------------- */

export const [PollingProvider, usePolling] =
  createContextHook<PollingContextValue>(() => {
    const { isAuthenticated, handleUnauthorized } = useAuth();
    const netInfo = useNetInfo();

    const [isPolling, setIsPolling] = useState(false);
    const [lastPollTime, setLastPollTime] = useState<number | null>(null);

    const intervalRef = useRef<NodeJS.Timeout | null>(null);
    const appState = useRef<AppStateStatus>(AppState.currentState);

    const hasStartedRef = useRef(false);
    const isStartingRef = useRef(false);
    const wasOfflineRef = useRef(false);

    /* ---------------------------------------------------------------------- */
    /*                         NETWORK SOURCE OF TRUTH                         */
    /* ---------------------------------------------------------------------- */

    const isNetworkReady = useMemo(() => {
      // NetInfo's browser reachability probe is unreliable (its HEAD / check
      // can fail even with a working connection); navigator.onLine is the
      // dependable offline signal on web.
      if (Platform.OS === "web") return netInfo.isConnected === true;
      return netInfo.isConnected === true && netInfo.isInternetReachable === true;
    }, [netInfo.isConnected, netInfo.isInternetReachable]);

    /* ---------------------------------------------------------------------- */
    /*                                POLLING                                  */
    /* ---------------------------------------------------------------------- */

    const poll = useCallback(
      async (silent = false) => {
        if (!isNetworkReady || !isAuthenticated) return;

        await runSinglePoll(async () => {
          // Only show polling indicator if it's the first poll or not silent
          if (!silent) setIsPolling(true);
          
          try {
            await pollAllEndpoints(silent);
            // Every successful synchronization (including silent, unchanged
            // polls) updates the last-sync timestamp.
            setLastPollTime(Date.now());
          } catch (e: any) {
            if (e.message === "UNAUTHORIZED") {
              console.warn("[Polling] Session expired during poll");
              stopPolling();
              await handleUnauthorized();
            } else {
              console.error("[Polling] Error:", e);
            }
          } finally {
            if (!silent) setIsPolling(false);
          }
        });
      },
      [isNetworkReady, isAuthenticated, handleUnauthorized]
    );

    /* ---------------------------------------------------------------------- */
    /*                       SCHEDULED HISTORICAL REFRESH                       */
    /* ---------------------------------------------------------------------- */

    const checkHistoricalRefresh = useCallback(async () => {
      try {
        const due = await isHistoricalRefreshDue();
        if (!due) return;
        console.log("[PollingContext] Historical refresh due, running...");
        await runHistoricalRefresh();
      } catch (e: any) {
        if (e?.message === "UNAUTHORIZED") {
          console.warn("[PollingContext] Historical refresh session expired");
          await handleUnauthorized();
        } else {
          console.error("[PollingContext] Historical refresh error:", e);
        }
      }
    }, [handleUnauthorized]);

    /* ---------------------------------------------------------------------- */
    /*                         BACKGROUND TASK SETUP                            */
    /* ---------------------------------------------------------------------- */

    const registerBackgroundTask = useCallback(async () => {
      if (Platform.OS === "web") return;
      const settings = await getPollingSettings();
      // On Android with unrestricted battery, we can try to push it
      // but BackgroundFetch itself is still limited by the OS to ~15m.
      // THE FOREGROUND SERVICE will keep the app process alive so setInterval works!
      const intervalSecs = Math.max(settings.interval * 60, 60); 

      try {
        await BackgroundFetch.registerTaskAsync(BACKGROUND_POLL_TASK, {
          minimumInterval: intervalSecs,
          stopOnTerminate: false,
          startOnBoot: true,
        });
        
        // Android-only keep-alive
        await startForegroundService();
      } catch (e) {
        console.error("[PollingContext] Registration failed:", e);
      }
    }, []);

    const unregisterBackgroundTask = useCallback(async () => {
      if (Platform.OS === "web") return;
      try {
        await BackgroundFetch.unregisterTaskAsync(BACKGROUND_POLL_TASK);
      } catch (e) {}
      await stopForegroundService();
    }, []);

    /* ---------------------------------------------------------------------- */
    /*                           START / STOP POLLING                           */
    /* ---------------------------------------------------------------------- */

    const startPolling = useCallback(async () => {
      if (isStartingRef.current || hasStartedRef.current) {
        console.log("[PollingContext] Polling already active or starting, skipping start.");
        return;
      }

      isStartingRef.current = true;
      try {
        let settings = await getPollingSettings();
        if (settings.enabled === false) {
          console.log("[PollingContext] Polling is disabled in settings");
          return;
        }

        hasStartedRef.current = true;

        // Perform initial poll
        await poll(false);

        // Run a scheduled historical refresh if it is due.
        await checkHistoricalRefresh();

        // 🔥 SELF-CORRECTING TIMEOUT PATTERN
        // More resilient than setInterval when JS thread is busy
        const scheduleNext = async () => {
          if (!hasStartedRef.current) return;
          
          const settings = await getPollingSettings();
          const delay = settings.interval * 60 * 1000;
          
          intervalRef.current = setTimeout(async () => {
            await poll(true);
            scheduleNext();
          }, delay);
        };

        scheduleNext();

        await registerBackgroundTask();
      } finally {
        isStartingRef.current = false;
      }
    }, [poll, isAuthenticated, isNetworkReady, registerBackgroundTask, checkHistoricalRefresh]);

    const stopPolling = useCallback(async () => {
      hasStartedRef.current = false;

      if (intervalRef.current) {
        clearTimeout(intervalRef.current as any);
        intervalRef.current = null;
      }

      setIsPolling(false);
      await unregisterBackgroundTask();
    }, [unregisterBackgroundTask]);

    /* ---------------------------------------------------------------------- */
    /*                         APP STATE (FOREGROUND)                           */
    /* ---------------------------------------------------------------------- */

    useEffect(() => {
      const sub = AppState.addEventListener("change", next => {
        if (
          appState.current.match(/inactive|background/) &&
          next === "active"
        ) {
          if (isAuthenticated && isNetworkReady) {
            startPolling();
            checkHistoricalRefresh();
          }
        }

        // When going background, ensure service is up if polling is active
        if (next === "background" || next === "inactive") {
            if (isAuthenticated && hasStartedRef.current) {
                startForegroundService();
            }
        }

        appState.current = next;
      });

      return () => sub.remove();
    }, [isAuthenticated, isNetworkReady, startPolling, checkHistoricalRefresh]);

    /* ---------------------------------------------------------------------- */
    /*                      AUTH + NETWORK GATED START                          */
    /* ---------------------------------------------------------------------- */

    useEffect(() => {
      if (!isAuthenticated) {
        stopPolling();
        return;
      }

      if (!isNetworkReady) return;

      startPolling();
    }, [isAuthenticated, isNetworkReady, startPolling, stopPolling]);

    /* ---------------------------------------------------------------------- */
    /*                         REAL RECONNECTION LOGIC                          */
    /* ---------------------------------------------------------------------- */

    useEffect(() => {
      const reachable = netInfo.isInternetReachable;
      if (Platform.OS === "web") {
        if (netInfo.isConnected === false) {
          wasOfflineRef.current = true;
          return;
        }
        if (wasOfflineRef.current) {
          wasOfflineRef.current = false;
          console.log("[PollingContext] Network back online. Debouncing sync...");
          const timer = setTimeout(() => {
            if (isAuthenticated && isNetworkReady) poll(true);
          }, 3000);
          return () => clearTimeout(timer);
        }
        return;
      }
      if (reachable === null) return;
      const isOffline = reachable === false;

      if (isOffline) {
        wasOfflineRef.current = true;
        return;
      }

      if (wasOfflineRef.current) {
        wasOfflineRef.current = false;

        console.log("[PollingContext] Network back online. Debouncing sync...");

        const timer = setTimeout(() => {
           if (isAuthenticated && isNetworkReady) {
            poll(true);
          }
        }, 3000); // Wait 3 seconds for connection to stabilize

        return () => clearTimeout(timer);
      }
    }, [netInfo.isInternetReachable, netInfo.isConnected, poll, isAuthenticated, isNetworkReady]);

    /* ---------------------------------------------------------------------- */

    const contextValue = useMemo(() => ({
      isPolling,
      lastPollTime,
      startPolling,
      stopPolling,
      poll,
    }), [
      isPolling,
      lastPollTime,
      startPolling,
      stopPolling,
      poll,
    ]);

    return contextValue;
  });