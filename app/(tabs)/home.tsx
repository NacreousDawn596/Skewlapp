import { useNetInfo } from "@react-native-community/netinfo";

import { useEffect, useMemo } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  Dimensions,
  Linking,
  Platform,
  ActivityIndicator,
} from "react-native";
import { useTheme, useFontScale } from "@/themes/ThemeContext";
import { useAuth } from "@/contexts/AuthContext";
import { usePolling } from "@/contexts/PollingContext";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getActivityFeed, clearActivityFeed } from "@/services/activity";
import { getCachedData } from "@/services/cache";
import { isNetworkAvailable } from "@/services/connectivity";
import { getAcademicIdentity, formatSectionGroupe } from "@/services/profileInfo";
import { getPollingSettings, savePollingSettings } from "@/services/polling";
import { ActivityItem } from "@/types/api";
import { Stack, useRouter } from "expo-router";
import {
  Bell,
  BellOff,
  TrendingUp,
  BookOpen,
  GraduationCap,
  ShieldAlert,
  Clock,
  FileText,
  User,
  WifiOff,
} from "lucide-react-native";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { LinearGradient } from "expo-linear-gradient";
import { Image } from "expo-image";
import { withReactQueryAuthHandler } from "@/services/apiErrorHandler";
import { fetchPortalPhotoDataUrl, portalDocumentUrl } from "@/api/webClient";

dayjs.extend(relativeTime);

const { width } = Dimensions.get("window");

const ActivityIcon = ({ type, accent, muted, scaled }: { type: ActivityItem["type"], accent: string, muted: string, scaled: (n: number) => number }) => {
  switch (type) {
    case "note":
      return <TrendingUp size={scaled(20)} color={accent} />;
    case "absence":
    case "sanction":
      return <Bell size={scaled(20)} color="#FF6B6B" />;
    default:
      return <Bell size={scaled(20)} color={muted} />;
  }
};

const ChevronRightComponent = ({ size, color }: { size: number; color: string }) => {
  return (
    <View style={{ transform: [{ rotate: '0deg' }] }}>
      <Text style={{ color, fontSize: size }}>›</Text>
    </View>
  );
}

export default function HomeScreen() {
  const { theme } = useTheme();
  const scale = useFontScale();
  const scaled = (size: number) => size * scale;
  const { profile, handleUnauthorized, isGradePrivacyEnabled } = useAuth();
  const { lastPollTime, isPolling, poll } = usePolling();
  const router = useRouter();
  const netInfo = useNetInfo();
  const identity = useMemo(() => getAcademicIdentity(profile), [profile]);
  const sectionGroupe = formatSectionGroupe(identity);

  const activityQuery = useQuery({
    queryKey: ["activity"],
    queryFn: withReactQueryAuthHandler(
      getActivityFeed,
      handleUnauthorized
    ),
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });

  const absencesQuery = useQuery({
    queryKey: ["absences_summary"],
    queryFn: withReactQueryAuthHandler(
      () => getCachedData("absences"),
      handleUnauthorized
    ),
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });

  const sanctionsQuery = useQuery({
    queryKey: ["sanctions_summary"],
    queryFn: withReactQueryAuthHandler(
      () => getCachedData("sanctions"),
      handleUnauthorized
    ),
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });

  useEffect(() => {
    if (!lastPollTime) {
      return;
    }

    void absencesQuery.refetch();
    void sanctionsQuery.refetch();
    void activityQuery.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastPollTime]);

  const pollingSettingsQuery = useQuery({
    queryKey: ["pollingSettings"],
    queryFn: getPollingSettings,
  });

  const updatePollingSettingsMutation = useMutation({
    mutationFn: savePollingSettings,
    onSuccess: () => {
      pollingSettingsQuery.refetch();
    },
  });

  const toggleNotifications = () => {
    const currentStatus = pollingSettingsQuery.data?.notificationsEnabled ?? true;
    updatePollingSettingsMutation.mutate({ notificationsEnabled: !currentStatus });
  };

  const notificationIcon = pollingSettingsQuery.data?.notificationsEnabled ? (
    <Bell size={24} color="#FFFFFF" />
  ) : (
    <BellOff size={24} color="#FFFFFF" />
  );

  const styles = StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.background,
    },
    scrollContent: {
      paddingBottom: 32,
    },
    headerGradient: {
      paddingTop: 20,
      paddingBottom: 30,
      paddingHorizontal: 20,
      borderBottomLeftRadius: 30,
      borderBottomRightRadius: 30,
    },
    profileRow: {
      flexDirection: "row",
      alignItems: "center",
      marginBottom: 20,
    },
    avatarContainer: {
      width: scaled(80),
      height: scaled(80),
      borderRadius: scaled(40),
      backgroundColor: "rgba(255,255,255,0.2)",
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 2,
      borderColor: "rgba(255,255,255,0.3)",
      marginRight: 16,
      overflow: "hidden",
    },
    avatar: {
      width: "100%",
      height: "100%",
    },
    welcomeMsg: {
      fontSize: scaled(16),
      color: "rgba(255,255,255,0.8)",
      fontWeight: "500",
    },
    profileName: {
      fontSize: scaled(26),
      fontWeight: "800",
      color: "#FFFFFF",
      marginTop: 2,
    },
    statusBadge: {
      backgroundColor: "rgba(255,255,255,0.25)",
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 12,
      alignSelf: "flex-start",
      marginTop: 8,
    },
    statusText: {
      color: "#FFFFFF",
      fontSize: scaled(12),
      fontWeight: "600",
    },
    statsContainer: {
      flexDirection: "row",
      justifyContent: "space-between",
      paddingHorizontal: 16,
      marginTop: -25,
    },
    statCard: {
      backgroundColor: theme.surface,
      width: (width - 48) / 3,
      padding: scaled(16),
      borderRadius: 20,
      alignItems: "center",
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.1,
      shadowRadius: 8,
      elevation: 5,
    },
    statValue: {
      fontSize: scaled(20),
      fontWeight: "800",
      color: theme.text,
      marginTop: 8,
    },
    statLabel: {
      fontSize: scaled(11),
      color: theme.muted,
      marginTop: 2,
      textAlign: "center",
    },
    section: {
      marginTop: 24,
      paddingHorizontal: 16,
    },
    sectionHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: 16,
    },
    sectionTitle: {
      fontSize: scaled(19),
      fontWeight: "700",
      color: theme.text,
    },
    viewAll: {
      fontSize: scaled(14),
      color: theme.accent,
      fontWeight: "600",
    },
    infoCard: {
      backgroundColor: theme.surface,
      borderRadius: 20,
      padding: 20,
    },
    infoRow: {
      flexDirection: "row",
      alignItems: "center",
      marginBottom: 12,
    },
    infoIcon: {
      width: scaled(36),
      height: scaled(36),
      borderRadius: 18,
      backgroundColor: theme.background,
      alignItems: "center",
      justifyContent: "center",
      marginRight: 12,
    },
    infoLabel: {
      fontSize: scaled(12),
      color: theme.muted,
    },
    infoValue: {
      fontSize: scaled(15),
      fontWeight: "600",
      color: theme.text,
    },
    activityCard: {
      backgroundColor: theme.surface,
      padding: 16,
      borderRadius: 16,
      marginBottom: 12,
      flexDirection: "row",
      alignItems: "center",
    },
    activityIcon: {
      width: scaled(44),
      height: scaled(44),
      borderRadius: 12,
      backgroundColor: theme.background,
      alignItems: "center",
      justifyContent: "center",
      marginRight: 14,
    },
    activityContent: {
      flex: 1,
    },
    activityTitle: {
      fontSize: scaled(15),
      fontWeight: "600",
      color: theme.text,
    },
    activityMeta: {
      flexDirection: "row",
      alignItems: "center",
      marginTop: 2,
    },
    activityTime: {
      fontSize: scaled(12),
      color: theme.muted,
    },
    emptyState: {
      backgroundColor: theme.surface,
      padding: 40,
      borderRadius: 24,
      alignItems: "center",
      justifyContent: "center",
    },
    emptyStateText: {
      fontSize: scaled(15),
      color: theme.muted,
      textAlign: "center",
      marginTop: 12,
    },
    offlineBanner: {
      padding: 12,
      backgroundColor: "#FF6B6B",
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
    },
    offlineText: {
      color: "white",
      marginLeft: 8,
      fontSize: 12,
      fontWeight: "600",
    },
  });

  // 🔥 OPTIMIZATION: Use useQuery to fetch avatar with the library's CookieJar.
  // This ensures we use the correct session and can cache the result.
  const avatarQuery = useQuery({
    queryKey: ["avatar", identity.code],
    queryFn: async () => {
      if (!identity.code) return null;
      if (!(await isNetworkAvailable())) return null;

      if (Platform.OS === "web") {
        return await fetchPortalPhotoDataUrl(identity.code);
      }

      const sessionId = profile?.session_id;
      if (!sessionId) return null;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const url = `https://schoolapp.ensam-umi.ac.ma/getphoto/${identity.code}`;
        const response = await fetch(url, {
          signal: controller.signal,
          headers: {
            Cookie: `JSESSIONID=${sessionId}`,
            Referer: "https://schoolapp.ensam-umi.ac.ma/index",
          },
        });

        if (!response.ok) return null;

        const blob = await response.blob();
        return new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.onerror = () => resolve(null as any);
          reader.readAsDataURL(blob);
        });
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
    enabled: !!identity.code && (Platform.OS === "web" ? netInfo.isConnected !== false : netInfo.isInternetReachable !== false),
    staleTime: 24 * 60 * 60 * 1000, // Cache for 24 hours
    gcTime: 24 * 60 * 60 * 1000,
  });

  const avatarUri = avatarQuery.data;

  const getAbsenceCount = () => {
    if (absencesQuery.isLoading && !absencesQuery.data) return "--";
    const data = absencesQuery.data as any;
    if (Array.isArray(data?.details)) {
      return data.details.length.toString();
    }
    return "--";
  };

  const getSanctionValue = () => {
    if (sanctionsQuery.isLoading && !sanctionsQuery.data) return "--";
    const data = sanctionsQuery.data as any;
    if (!data) return "--";

    if (typeof data.Sanction === "string" && data.Sanction.trim().length > 0) {
      return data.Sanction;
    }

    const sanctionDetails = Array.isArray(data)
      ? data
      : Array.isArray(data?.details)
        ? data.details
        : [];

    if (sanctionDetails.length > 0) {
      return "Recorded";
    }

    if (Array.isArray(data?.Elements_non_autorises) && data.Elements_non_autorises.length > 0) {
      return "Restricted";
    }

    return "--";
  };

  const isOffline = Platform.OS === "web" ? netInfo.isConnected === false : netInfo.isInternetReachable === false;

  return (
    <View style={styles.container}>
      <Stack.Screen
        options={{
          headerShown: false,
        }}
      />
      {isOffline && (
        <View style={styles.offlineBanner}>
          <WifiOff size={16} color="white" />
          <Text style={styles.offlineText}>Vous êtes hors ligne</Text>
        </View>
      )}
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={isPolling}
            onRefresh={() => poll(false)}
            tintColor={theme.accent}
          />
        }
      >
        <LinearGradient
          colors={[theme.accent, theme.primary]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.headerGradient}
        >
          <View style={styles.profileRow}>
            <View style={styles.avatarContainer}>
              {avatarUri ? (
                <Image source={{ uri: avatarUri }} style={styles.avatar} contentFit="cover" cachePolicy="disk" />
              ) : (
                <User size={40} color="#FFFFFF" />
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.welcomeMsg}>Bonjour,</Text>
              <Text style={styles.profileName} numberOfLines={1}>
                {profile?.basic_info?.full_name?.split(" ")[0] || "Étudiant"}
              </Text>
              <View style={styles.statusBadge}>
                <Text style={styles.statusText}>
                  {identity.code || "Étudiant Actif"}
                </Text>
              </View>
              {lastPollTime && (
                <Text style={{ color: "white", fontSize: 12, marginTop: 4 }}>
                  Dernière mise à jour: {dayjs(lastPollTime).fromNow()}
                </Text>
              )}
            </View>
            <TouchableOpacity style={styles.avatarContainer} onPress={toggleNotifications}>
              {notificationIcon}
            </TouchableOpacity>
          </View>
        </LinearGradient>

        <View style={styles.statsContainer}>
          <TouchableOpacity
            style={styles.statCard}
            onPress={() => {
              const url = profile?.download_links?.attestation_scolarite;
              if (!url) return;
              if (Platform.OS === "web") {
                window.open(portalDocumentUrl(url), "_blank", "noopener,noreferrer");
              } else {
                Linking.openURL(`https://schoolapp.ensam-umi.ac.ma${url}`);
              }
            }}
          >
            <FileText size={24} color="#4ECDC4" />
            <Text style={styles.statValue}>PDF</Text>
            <Text style={styles.statLabel}>Scolarité</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.statCard}
            onPress={() => router.push("/absences")}
          >
            <Clock size={24} color="#FF6B6B" />
            <Text style={styles.statValue}>{getAbsenceCount()}</Text>
            <Text style={styles.statLabel}>Absences</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.statCard}
            onPress={() => router.push({ pathname: "/absences", params: { tab: "sanctions" } })}
          >
            <ShieldAlert size={24} color="#FFD93D" />
            <Text style={styles.statValue}>{getSanctionValue()}</Text>
            <Text style={styles.statLabel}>Sanctions</Text>
          </TouchableOpacity>
        </View>


        {!lastPollTime && isPolling && (
          <View style={{ paddingHorizontal: 16, marginTop: 12 }}>
            <View style={{ backgroundColor: theme.surface, padding: 12, borderRadius: 16, flexDirection: 'row', alignItems: 'center' }}>
              <ActivityIndicator size="small" color={theme.accent} />
              <Text style={{ marginLeft: 10, color: theme.muted, fontSize: 13, fontWeight: '600' }}>Synchronisation initiale des données en cours...</Text>
            </View>
          </View>
        )}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Informations académiques</Text>
          <View style={[styles.infoCard, { marginTop: 12 }]}>
            <View style={styles.infoRow}>
              <View style={styles.infoIcon}>
                <GraduationCap size={20} color={theme.accent} />
              </View>
              <View>
                <Text style={styles.infoLabel}>Programme / Filière</Text>
                <Text style={styles.infoValue}>{identity.filiere || "N/A"}</Text>
              </View>
            </View>
            <View style={styles.infoRow}>
              <View style={styles.infoIcon}>
                <TrendingUp size={20} color={theme.accent} />
              </View>
              <View>
                <Text style={styles.infoLabel}>Niveau</Text>
                <Text style={styles.infoValue}>{identity.niveau || "N/A"}</Text>
              </View>
            </View>
            <View style={[styles.infoRow, { marginBottom: 0 }]}>
              <View style={styles.infoIcon}>
                <BookOpen size={20} color={theme.accent} />
              </View>
              <View>
                <Text style={styles.infoLabel}>Section / Groupe</Text>
                <Text style={styles.infoValue}>{sectionGroupe || "N/A"}</Text>
              </View>
            </View>
          </View>
        </View>

        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Mises à jour récentes</Text>
            <TouchableOpacity onPress={async () => { await clearActivityFeed(); activityQuery.refetch(); }}>
              <Text style={styles.viewAll}>Effacer</Text>
            </TouchableOpacity>
          </View>

          {activityQuery.data && activityQuery.data.length > 0 ? (
            activityQuery.data.slice(0, 5).map((activity) => (
              <TouchableOpacity
                key={activity.id}
                style={styles.activityCard}
                activeOpacity={0.7}
              >
                <View style={styles.activityIcon}>
                  <ActivityIcon
                    type={activity.type}
                    accent={theme.accent}
                    muted={theme.muted}
                    scaled={scaled}
                  />
                </View>
                <View style={styles.activityContent}>
                  <Text style={styles.activityTitle}>{activity.title}</Text>
                  <View style={styles.activityMeta}>
                    {activity.description && (
                      <Text style={[styles.activityTime, { marginBottom: 2, color: theme.text, opacity: 0.8 }]}>
                        {isGradePrivacyEnabled ? "••••" : activity.description}
                      </Text>
                    )}
                    <Text style={styles.activityTime}>
                      {dayjs(activity.timestamp).fromNow()}
                    </Text>
                  </View>
                </View>
                <ChevronRightComponent size={18} color={theme.muted} />
              </TouchableOpacity>
            ))
          ) : (
            <View style={styles.emptyState}>
              <Bell size={40} color={theme.muted} />
              <Text style={styles.emptyStateText}>
                Aucune activité récente. Les mises à jour apparaîtront ici.
              </Text>
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}
