import { AppState, AppStateStatus } from "react-native";
import createContextHook from "@nkzw/create-context-hook";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState, useEffect, useRef } from "react";
import * as LocalAuthentication from 'expo-local-authentication';

import { apiClient, schoolAppClient, secureStorage } from "../api/client";
import { clearAllCache } from "../services/cache";
import { isNetworkAvailable, isPortalReachable } from "../services/connectivity";
import { UserProfile } from "../types/api";
import { getPollingSettings } from "../services/polling";
import { queryClient } from "../services/queryClient";

interface AuthContextValue {
  isAuthenticated: boolean;
  profile: UserProfile | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  handleUnauthorized: () => Promise<void>;
  loginError: string | null;
  isLoggingIn: boolean;
  hasAttemptedAutoLogin: boolean;
  isLocked: boolean;
  setIsLocked: (locked: boolean) => void;
  unlock: () => Promise<boolean>;
  isGradePrivacyEnabled: boolean;
  setIsGradePrivacyEnabled: (enabled: boolean) => void;
  isBiometricLockEnabled: boolean;
  setIsBiometricLockEnabled: (enabled: boolean) => void;
}

const PROFILE_KEY = "profile";

export const [AuthProvider, useAuth] =
  createContextHook<AuthContextValue>(() => {
    const [isAuthenticated, setIsAuthenticated] = useState(false);
    const [profile, setProfile] = useState<UserProfile | null>(null);
    const [loginError, setLoginError] = useState<string | null>(null);
    const [isLocked, setIsLocked] = useState(false);
    const [isGradePrivacyEnabled, setIsGradePrivacyEnabled] = useState(false);
    const [isBiometricLockEnabled, setIsBiometricLockEnabled] = useState(false);
    
    const appState = useRef(AppState.currentState);
    const isAuthenticating = useRef(false);
    const handlingUnauthorizedRef = useRef(false);

    // Initial check for lock and privacy settings
    useEffect(() => {
      const initSettings = async () => {
        const settings = await getPollingSettings();
        setIsBiometricLockEnabled(settings.biometricLock);
        setIsGradePrivacyEnabled(settings.gradePrivacy);
        
        // If biometric lock is enabled, start as locked
        if (settings.biometricLock) {
            setIsLocked(true);
        }
      };
      initSettings();
    }, []);

    // AppState listener for background locking
    useEffect(() => {
        const subscription = AppState.addEventListener("change", (nextAppState: AppStateStatus) => {
            if (
                appState.current.match(/active/) &&
                nextAppState.match(/inactive|background/)
            ) {
                // If biometric lock is enabled, lock the app when going to background
                if (isBiometricLockEnabled && !isLocked) {
                    console.log("[AuthContext] App backgrounded, locking...");
                    setIsLocked(true);
                }
            }
            appState.current = nextAppState;
        });

        return () => {
            subscription.remove();
        };
    }, [isBiometricLockEnabled]);

    const unlock = useCallback(async () => {
        if (isAuthenticating.current) return false;

        try {
            isAuthenticating.current = true;
            const hasHardware = await LocalAuthentication.hasHardwareAsync();
            const isEnrolled = await LocalAuthentication.isEnrolledAsync();

            if (!hasHardware || !isEnrolled) {
                setIsLocked(false);
                return true;
            }

            const result = await LocalAuthentication.authenticateAsync({
                promptMessage: 'Authentification requise',
                fallbackLabel: 'Utiliser le code',
                disableDeviceFallback: false,
            });

            if (result.success) {
                setIsLocked(false);
                return true;
            }
            return false;
        } catch (e) {
            console.error('[Auth] Unlock failed:', e);
            return false;
        } finally {
            isAuthenticating.current = false;
        }
    }, []);

    /**
     * AUTH CHECK (startup)
     * - Try stored credentials (online)
     * - Fallback to stored profile (offline)
     */
    const checkAuthQuery = useQuery({
      queryKey: ["auth", "check"],
      queryFn: async () => {
        console.log("[AuthContext] Checking auth state...");

        const credentials = await apiClient.getCredentials();

        if (credentials && (await isNetworkAvailable())) {
          try {
            const success = await schoolAppClient.login(
              credentials.email,
              credentials.pass
            );

            if (success) {
              const profileData =
                (await schoolAppClient.getProfile()) as UserProfile | null;

              if (profileData) {
                const cookies = await schoolAppClient.httpClient.cookieJar.get(schoolAppClient.baseUrl);
                const sessionIdMatch = cookies.match(/JSESSIONID=([^;]+)/);
                if (sessionIdMatch) {
                  profileData.session_id = sessionIdMatch[1];
                }

                await secureStorage.setItem(
                  PROFILE_KEY,
                  JSON.stringify(profileData)
                );

                setProfile(profileData);
                setIsAuthenticated(true);

                return {
                  isAuthenticated: true,
                  autoLoginAttempted: true,
                };
              }
            }
          } catch (e: any) {
            console.error("[AuthContext] Auto-login failed:", e);
          }
        }

        // Offline / fallback profile
        const storedProfile = await secureStorage.getItem(PROFILE_KEY);
        if (storedProfile) {
          const parsed = JSON.parse(storedProfile) as UserProfile;
          setProfile(parsed);
          setIsAuthenticated(true);

          return {
            isAuthenticated: true,
            autoLoginAttempted: !!credentials,
          };
        }

        setProfile(null);
        setIsAuthenticated(false);

        return {
          isAuthenticated: false,
          autoLoginAttempted: false,
        };
      },
      retry: false,
    });

    /**
     * LOGIN (online only)
     */
    const loginMutation = useMutation({
      mutationFn: async ({
        email,
        password,
      }: {
        email: string;
        password: string;
      }) => {
        setLoginError(null);

        if (!(await isNetworkAvailable())) {
          throw new Error(
            "No internet connection. Connect once to log in."
          );
        }

        const success = await schoolAppClient.login(email, password);
        if (!success) {
          throw new Error("Login failed. Please check your credentials.");
        }

        const profileData =
          (await schoolAppClient.getProfile()) as UserProfile | null;

        if (!profileData) {
          throw new Error("Login succeeded but profile fetch failed.");
        }

        const cookies = await schoolAppClient.httpClient.cookieJar.get(schoolAppClient.baseUrl);
        const sessionIdMatch = cookies.match(/JSESSIONID=([^;]+)/);
        if (sessionIdMatch) {
          profileData.session_id = sessionIdMatch[1];
        }

        await apiClient.saveCredentials(email, password);
        await secureStorage.setItem(
          PROFILE_KEY,
          JSON.stringify(profileData)
        );

        return profileData;
      },
      onSuccess: async (profileData) => {
        await clearAllCache();
        setProfile(profileData);
        setIsAuthenticated(true);
      },
      onError: (error: any) => {
        setLoginError(error?.message ?? "Login failed.");
      },
    });

    /**
     * LOGOUT
     */
    const logoutMutation = useMutation({
      mutationFn: async () => {
        await Promise.all([
          apiClient.clearCredentials(),
          secureStorage.removeItem(PROFILE_KEY),
          clearAllCache(),
          // Clears the live portal session: resets the native cookie jar and,
          // on web, the Worker session token kept in localStorage.
          schoolAppClient.logout(),
        ]);
      },
      onSuccess: () => {
        queryClient.clear();
        setProfile(null);
        setIsAuthenticated(false);
      },
    });

    /**
     * Re-authenticate silently with saved credentials when possible.
     * Falls back to cached profile while offline.
     */
    const attemptSilentReauth = useCallback(async (): Promise<boolean> => {
      const credentials = await apiClient.getCredentials();
      if (!credentials) {
        return false;
      }

      const net = await isNetworkAvailable();
      if (!net) {
        console.log("[AuthContext] Offline - keeping cached session alive");
        return !!profile;
      }

      try {
        console.log("[AuthContext] Attempting silent re-authentication...");
        const success = await schoolAppClient.login(
          credentials.email,
          credentials.pass
        );

        if (!success) {
          return false;
        }

        const profileData =
          (await schoolAppClient.getProfile()) as UserProfile | null;

        if (!profileData) {
          return false;
        }

        const cookies = await schoolAppClient.httpClient.cookieJar.get(schoolAppClient.baseUrl);
        const sessionIdMatch = cookies.match(/JSESSIONID=([^;]+)/);
        if (sessionIdMatch) {
          profileData.session_id = sessionIdMatch[1];
        }

        await secureStorage.setItem(
          PROFILE_KEY,
          JSON.stringify(profileData)
        );

        setProfile(profileData);
        setIsAuthenticated(true);

        console.log("[AuthContext] Silent re-authentication succeeded");
        return true;
      } catch (error) {
        console.error("[AuthContext] Silent re-authentication failed:", error);
        return false;
      }
    }, [profile]);

    /**
     * Centralized UNAUTHORIZED handler.
     * While offline, stay authenticated on cached data.
     * When back online, try saved credentials before forcing logout.
     */
    const handleUnauthorized = useCallback(async () => {
      if (handlingUnauthorizedRef.current) {
        return;
      }
      handlingUnauthorizedRef.current = true;

      try {
        if (!(await isNetworkAvailable())) {
          console.warn(
            "[AuthContext] Ignoring UNAUTHORIZED while offline and keeping cached session"
          );
          return;
        }

        const recovered = await attemptSilentReauth();
        if (recovered) {
          return;
        }

        // Silent re-auth failed. Only log out when the portal is actually
        // reachable — an unreachable portal means a network problem, not an
        // expired session, and logging out would throw away the cached data.
        if (!(await isPortalReachable())) {
          console.warn(
            "[AuthContext] Portal unreachable after failed re-auth - keeping cached session"
          );
          return;
        }

        console.warn("[AuthContext] Session expired and silent re-auth failed - logging out");
        await logoutMutation.mutateAsync();
      } finally {
        handlingUnauthorizedRef.current = false;
      }
    }, [profile, logoutMutation, attemptSilentReauth]);

    const contextValue = useMemo(() => ({
      isAuthenticated,
      profile,
      isLoading: checkAuthQuery.isLoading,
      login: async (email: string, password: string) => {
        await loginMutation.mutateAsync({ email, password });
      },
      logout: async () => logoutMutation.mutateAsync(),
      handleUnauthorized,
      loginError,
      isLoggingIn: loginMutation.isPending,
      hasAttemptedAutoLogin:
        checkAuthQuery.data?.autoLoginAttempted ?? false,
      isLocked,
      setIsLocked,
      unlock,
      isGradePrivacyEnabled,
      setIsGradePrivacyEnabled,
      isBiometricLockEnabled,
      setIsBiometricLockEnabled,
    }), [
      isAuthenticated,
      profile,
      checkAuthQuery.isLoading,
      checkAuthQuery.data?.autoLoginAttempted,
      loginMutation,
      logoutMutation,
      handleUnauthorized,
      loginError,
      isLocked,
      setIsLocked,
      unlock,
      isGradePrivacyEnabled,
      setIsGradePrivacyEnabled,
      isBiometricLockEnabled,
      setIsBiometricLockEnabled,
    ]);

    return contextValue;
  });
