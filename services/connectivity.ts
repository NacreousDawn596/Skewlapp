import NetInfo from "@react-native-community/netinfo";
import * as Network from "expo-network";

export const PORTAL_ORIGIN = "https://schoolapp.ensam-umi.ac.ma";

/**
 * True when the device has a working internet connection.
 * Treats an unknown reachability as available so a transient NetInfo reading
 * never stops a legitimate request; only a definite offline state blocks it.
 */
export async function isNetworkAvailable(): Promise<boolean> {
  try {
    const net = await Network.getNetworkStateAsync();
    if (net.isConnected === false || net.isInternetReachable === false) {
      return false;
    }
    if (net.isConnected === true && net.isInternetReachable === true) {
      return true;
    }
    const info = await NetInfo.fetch();
    return info.isConnected !== false && info.isInternetReachable !== false;
  } catch {
    return true;
  }
}

/**
 * Cheap probe to tell "the device has no internet" apart from "the portal
 * rejected our session". Only a real HTTP response from the portal counts.
 */
export async function isPortalReachable(timeoutMs = 6000): Promise<boolean> {
  if (!(await isNetworkAvailable())) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(PORTAL_ORIGIN, {
      method: "HEAD",
      signal: controller.signal,
      cache: "no-store",
    });
    return response.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
