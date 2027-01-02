import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Dimensions,
  ActivityIndicator,
  RefreshControl,
  Modal,
  BackHandler,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useTheme } from "@/themes/ThemeContext";
import { Stack } from "expo-router";
import {
  ChevronLeft,
  Book,
  Award,
  Layers,
  History,
  Calendar,
  Layers2,
  X,
} from "lucide-react-native";
import { useAuth } from "@/contexts/AuthContext";
import { usePolling } from "@/contexts/PollingContext";
import { useQuery } from "@tanstack/react-query";
import { getCachedData, getCachedElementNames } from "@/services/cache";
import { withReactQueryAuthHandler } from "@/services/apiErrorHandler";
import { getAcademicIdentity } from "@/services/profileInfo";
import { resolveElementNames } from "@/services/nameResolver";
import {
  fetchItemStats,
  formatStatLabel,
  isImportantStat,
  StatsKind,
} from "@/services/stats";
import { getPassingThreshold, buildSemesterTrend } from "@/services/grades";
import GradeTrendChart from "@/components/GradeTrendChart";
import { hapticSelection } from "@/services/haptics";

const { width } = Dimensions.get("window");

type Category = "currentElems" | "currentMods" | "allElems" | "allMods" | "semestres" | "annees";

interface MenuItem {
  id: Category;
  title: string;
  iconName: string;
  color: string;
}

const NoteElementItem = ({ item, name, theme, styles, category, onStatsPress, isGradePrivacyEnabled, studentNiveau }: any) => {
  const threshold = getPassingThreshold(item.Niveau ?? studentNiveau);
  const isPassing = (typeof item.noteVal === 'number' && item.noteVal >= threshold) || item.gradeStr === "V";
  return (
    <View style={styles.dataCard}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <View style={{ flex: 1 }}>
          <Text style={styles.dataTitle}>{name || item.code}</Text>
          <Text style={styles.dataMeta}>{item.code} {item.AU ? `• ${item.AU}` : ""}</Text>
        </View>
        <TouchableOpacity style={{ alignItems: 'flex-end' }} onPress={() => onStatsPress("element", item)}>
          <Text style={[styles.dataGrade, { color: isPassing ? "#6BCB77" : theme.accent, fontSize: category === "currentElems" ? 22 : 18 }]}>
            {isGradePrivacyEnabled ? "••" : item.gradeStr}
          </Text>
        </TouchableOpacity>
      </View>

      {category === "currentElems" && (
        <View style={styles.gradeGrid}>
          {[
            { label: "CC", val: item.CC, type: "cc" },
            { label: "EX", val: item.EX, type: "ex" },
            { label: "TP", val: item.TP, type: "tp" },
            { label: "SO", val: item.MoySO, type: null },
            { label: "RAT", val: item.RAT, type: "rat" },
            { label: "MOY", val: item.Moy, bold: true, type: "moy" }
          ].map((g, i) => (
            <TouchableOpacity key={i} style={styles.gradeBox} onPress={() => g.type ? onStatsPress("element", item, g.type) : null}>
              <Text style={styles.gradeLabel}>{g.label}</Text>
              <Text style={[styles.gradeVal, g.bold && { color: isPassing ? "#6BCB77" : theme.accent, fontWeight: '800' }]}>
                {isGradePrivacyEnabled ? "••" : (g.val ?? "--")}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
};

const NoteModuleItem = ({ item, name, theme, styles, onStatsPress, isGradePrivacyEnabled, studentNiveau }: any) => {
  const threshold = getPassingThreshold(item.Niveau ?? studentNiveau);
  const isPassing = (typeof item.noteVal === 'number' && item.noteVal >= threshold) || item.gradeStr === "V";
  return (
    <TouchableOpacity style={styles.dataCard} onPress={() => onStatsPress("module", item)}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <View style={{ flex: 1 }}>
          <Text style={styles.dataTitle}>{name || item.code}</Text>
          <Text style={styles.dataMeta}>{item.code} {item.AU ? `• ${item.AU}` : ""}</Text>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={[styles.dataGrade, { color: isPassing ? "#6BCB77" : theme.accent }]}>
            {isGradePrivacyEnabled ? "••" : item.gradeStr}
          </Text>
          {item.Dec && <Text style={styles.dataMeta}>{item.Dec}</Text>}
        </View>
      </View>
    </TouchableOpacity>
  );
};

const NoteSummaryItem = ({ item, theme, styles, onStatsPress, isGradePrivacyEnabled, studentNiveau }: any) => {
  const threshold = getPassingThreshold(item.Niveau ?? studentNiveau);
  const isPassing = (typeof item.noteVal === 'number' && item.noteVal >= threshold) || item.gradeStr === "V";
  return (
    <TouchableOpacity
      style={[styles.dataCard, { borderLeftWidth: 4, borderLeftColor: isPassing ? "#6BCB77" : theme.accent }]}
      onPress={() => onStatsPress(item.Semestre ? "semester" : "year", item)}
    >
      <View style={{ flex: 1 }}>
        <Text style={styles.dataTitle}>{item.Semestre || item.Niveau}</Text>
        <Text style={styles.dataMeta}>{item.AU} • {item.Statut || "Résultat de la Session"}</Text>
        {item.Decision && <Text style={[styles.dataMeta, { fontWeight: '700', color: theme.text }]}>{item.Decision}</Text>}
        {item.Classement && <Text style={styles.dataMeta}>Rang: {item.Classement}</Text>}
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <Text style={[styles.dataGrade, { color: isPassing ? "#6BCB77" : theme.accent, fontSize: 24 }]}>
          {isGradePrivacyEnabled ? "••" : item.gradeStr}
        </Text>
        {item.PJ && <Text style={styles.dataMeta}>PJ: {item.PJ}</Text>}
      </View>
    </TouchableOpacity>
  );
};

const MENU_ITEMS: MenuItem[] = [
  { id: "currentElems", title: "Elements en cours", iconName: "Book", color: "#4D96FF" },
  { id: "currentMods", title: "Modules en cours", iconName: "Layers", color: "#6BCB77" },
  { id: "allElems", title: "Elements", iconName: "History", color: "#FFD93D" },
  { id: "allMods", title: "Modules", iconName: "Layers2", color: "#FF6B6B" },
  { id: "semestres", title: "Semestres", iconName: "Calendar", color: "#F97316" },
  { id: "annees", title: "Années", iconName: "Award", color: "#92A9BD" },
];

export default function NotesScreen() {
  const { theme } = useTheme();
  const { profile, handleUnauthorized, isGradePrivacyEnabled } = useAuth();
  const [selectedCategory, setSelectedCategory] = useState<Category | null>(null);
  const [statsModalVisible, setStatsModalVisible] = useState(false);
  const [selectedItem, setSelectedItem] = useState<any>(null);
  const [statsType, setStatsType] = useState<"cc" | "ex" | "tp" | "rat" | "moy">("moy");
  const [itemType, setItemType] = useState<"element" | "module" | "semester" | "year">("element");
  const { lastPollTime, isPolling, poll } = usePolling();
  const [hasPolledCategory, setHasPolledCategory] = useState<Set<Category>>(new Set());
  const identity = useMemo(() => getAcademicIdentity(profile), [profile]);

  useEffect(() => {
    if (!selectedCategory || hasPolledCategory.has(selectedCategory)) {
      return;
    }

    let cancelled = false;
    const checkAndPoll = async () => {
      const cached = await getCachedData(selectedCategory);
      if (!cached) {
        await poll(false);
      }
      if (!cancelled) {
        setHasPolledCategory((prev) => new Set([...prev, selectedCategory]));
      }
    };

    void checkAndPoll();
    return () => {
      cancelled = true;
    };
  }, [selectedCategory, poll, hasPolledCategory]);

  const dataQuery = useQuery({
    queryKey: ["notes_data", selectedCategory],
    queryFn: withReactQueryAuthHandler(
      async () => {
        if (!selectedCategory) return null;
        return getCachedData(selectedCategory);
      },
      handleUnauthorized
    ),
    enabled: !!selectedCategory,
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });

  useEffect(() => {
    if (!lastPollTime) return;
    void dataQuery.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastPollTime]);

  const studentNiveau = identity.niveau;

  const trendQuery = useQuery({
    queryKey: ["trend_semestres"],
    queryFn: withReactQueryAuthHandler(
      () => getCachedData("semestres"),
      handleUnauthorized
    ),
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });

  const trendPoints = useMemo(() => buildSemesterTrend(trendQuery.data), [trendQuery.data]);

  const handleCategoryPress = (category: Category) => {
    // 🔥 OPTIMIZATION: Remove LayoutAnimation for complex lists to avoid Android native crashes
    setSelectedCategory(category);
  };

  const handleBack = () => {
    setSelectedCategory(null);
  };

  useFocusEffect(
    useCallback(() => {
      const onBackPress = () => {
        if (statsModalVisible) {
          setStatsModalVisible(false);
          return true;
        }

        if (selectedCategory) {
          handleBack();
          return true;
        }

        return false;
      };

      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        onBackPress
      );

      return () => subscription.remove();
    }, [selectedCategory, statsModalVisible])
  );

  const getVal = (item: any) => {
    const v = item.note ?? item.Moy ?? item.Note ?? item.Moyenne ?? item["Moy SEM"] ?? item["Moy Année"] ?? item["Moy Annee"];
    if (v === null || v === undefined || v === "" || v === "--") return null;
    return typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v;
  };

  const getDisplayName = (item: any, mappedName?: string) => {
    const candidates = [
      mappedName,
      item?.Intitule,
      item?.intitule,
      item?.Intitulé,
      item?.name,
      item?.Name,
      item?.Libelle,
      item?.Libellé,
      item?.Module,
      item?.Element,
      item?.Semestre,
      item?.Niveau,
      item?.code,
    ];

    const found = candidates.find(
      (value) => typeof value === "string" && value.trim().length > 0
    );

    return found || "Unknown";
  };

  const nameItems = useMemo(() => {
    const all = [dataQuery.data, trendQuery.data].flatMap((data) =>
      Array.isArray(data) ? data : []
    );
    return all;
  }, [dataQuery.data, trendQuery.data]);

  // Shared, single-flight, offline-safe name resolution for both current and
  // historical elements/modules. Never depends on React Query result objects
  // (that used to trigger an infinite refetch loop and crash on tab switches).
  const cachedNamesQuery = useQuery<Record<string, string>>({
    queryKey: ["cached_element_names"],
    queryFn: () => getCachedElementNames(),
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const moduleMappingsQuery = useQuery<Record<string, string>>({
    queryKey: ["global_name_mappings", identity.filiere],
    queryFn: () => resolveElementNames(identity.filiere, nameItems),
    enabled: !!identity.filiere,
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const moduleMappings = moduleMappingsQuery.data ?? cachedNamesQuery.data;

  const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.background },
    header: { flexDirection: "row", alignItems: "center", padding: 16, backgroundColor: theme.surface },
    headerTitle: { fontSize: 20, fontWeight: "700", color: theme.text, marginLeft: selectedCategory ? 12 : 0 },
    scrollContent: { padding: 16 },
    menuGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between" },
    menuCard: { backgroundColor: theme.surface, width: (width - 48) / 2, padding: 20, borderRadius: 24, marginBottom: 16, alignItems: "center", elevation: 2 },
    iconBg: { width: 50, height: 50, borderRadius: 15, alignItems: "center", justifyContent: "center", marginBottom: 12 },
    menuTitle: { fontSize: 15, fontWeight: "600", color: theme.text, textAlign: "center" },
    dataCard: { backgroundColor: theme.surface, borderRadius: 20, padding: 16, marginBottom: 12, elevation: 2 },
    dataTitle: { fontSize: 16, fontWeight: "700", color: theme.text, marginBottom: 2 },
    dataGrade: { fontSize: 18, fontWeight: "800", color: theme.accent },
    dataMeta: { fontSize: 12, color: theme.muted, marginTop: 2 },
    emptyContainer: { padding: 40, alignItems: "center" },
    emptyText: { color: theme.muted, textAlign: "center", fontSize: 16 },
    gradeGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.background, justifyContent: 'space-between' },
    gradeBox: { width: '30%', marginBottom: 8, alignItems: 'center' },
    gradeLabel: { fontSize: 10, fontWeight: '700', color: theme.muted, textTransform: 'uppercase', marginBottom: 2 },
    gradeVal: { fontSize: 14, fontWeight: '600', color: theme.text },
    modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "center", alignItems: "center" },
    statsModal: { backgroundColor: theme.surface, borderRadius: 24, padding: 24, width: "85%", maxHeight: "80%", elevation: 10 },
    statsHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 },
    statsTitle: { fontSize: 18, fontWeight: "800", color: theme.text, flex: 1 },
    statsRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.background },
    statsLabel: { fontSize: 13, fontWeight: "600", color: theme.muted, flex: 1 },
    statsValue: { fontSize: 14, fontWeight: "700", color: theme.accent, textAlign: "right" },
  });

  const { data: statsData, isLoading: statsLoading } = useQuery({
    queryKey: [
      "item_stats",
      itemType,
      selectedItem?.CodeElem || selectedItem?.CodeMod || selectedItem?.Semestre || selectedItem?.Niveau,
      selectedItem?.AU,
      statsType,
    ],
    queryFn: () =>
      fetchItemStats(
        itemType as StatsKind,
        selectedItem,
        statsType
      ),
    enabled: statsModalVisible && !!selectedItem,
    staleTime: 5 * 60 * 1000,
    gcTime: 5 * 60 * 1000,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const handleStatsPress = (type: "element" | "module" | "semester" | "year", item: any, subType?: "cc" | "ex" | "tp" | "rat" | "moy") => {
    setSelectedItem(item);
    setItemType(type);
    setStatsType(subType || "moy");
    setStatsModalVisible(true);
    hapticSelection();
  };

  const statsModalTitle = selectedItem
    ? selectedItem.Semestre || selectedItem.Niveau
      ? `${selectedItem.Semestre || selectedItem.Niveau}${selectedItem.AU ? ` • ${selectedItem.AU}` : ""}`
      : `${getDisplayName(selectedItem, moduleMappings?.[selectedItem?.code])} (${selectedItem?.code})`
    : "";

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        {selectedCategory && (
          <TouchableOpacity onPress={handleBack}>
            <ChevronLeft size={24} color={theme.text} />
          </TouchableOpacity>
        )}
        <Text style={styles.headerTitle}>
          {selectedCategory ? MENU_ITEMS.find(i => i.id === selectedCategory)?.title : "Relevés de Notes"}
        </Text>
      </View>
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
        {!lastPollTime && isPolling && (
          <View style={{ marginBottom: 16 }}>
            <View style={{ backgroundColor: theme.surface, padding: 12, borderRadius: 16, flexDirection: 'row', alignItems: 'center' }}>
              <ActivityIndicator size="small" color={theme.accent} />
              <Text style={{ marginLeft: 10, color: theme.muted, fontSize: 13, fontWeight: '600' }}>Synchronisation initiale en cours...</Text>
            </View>
          </View>
        )}

        {!selectedCategory ? (
          <View>
            {trendPoints.length > 0 && (
              <View style={{ marginBottom: 24 }}>
                <Text style={[styles.menuTitle, { marginBottom: 12 }]}>Évolution des moyennes</Text>
                <GradeTrendChart points={trendPoints} threshold={getPassingThreshold(studentNiveau)} />
              </View>
            )}
            <View style={styles.menuGrid}>
              {MENU_ITEMS.map((item) => (
                <TouchableOpacity key={item.id} style={styles.menuCard} onPress={() => handleCategoryPress(item.id)} activeOpacity={0.7}>
                  <View style={[styles.iconBg, { backgroundColor: item.color + "15" }]}>
                    {(() => {
                      const iconProps = { size: 22, color: item.color };
                      if (item.iconName === "Book") return <Book {...iconProps} />;
                      if (item.iconName === "Layers") return <Layers {...iconProps} />;
                      if (item.iconName === "History") return <History {...iconProps} />;
                      if (item.iconName === "Layers2") return <Layers2 {...iconProps} />;
                      if (item.iconName === "Calendar") return <Calendar {...iconProps} />;
                      return <Award {...iconProps} />;
                    })()}
                  </View>
                  <Text style={styles.menuTitle}>{item.title}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        ) : (
          // A nested FlatList inside this ScrollView swallows touches on
          // Android, breaking both scrolling over cards and taps on them.
          ((dataQuery.data as any[]) || []).map((item, index) => {
            const mappings = (moduleMappings && typeof moduleMappings === 'object') ? moduleMappings : {};
            const codeKey = item.CodeElem || item.CodeMod || item.Semestre || item.Niveau || "Unknown";
            const noteVal = getVal(item);
            const gradeStr = item.note || item.Moy || item.Moy_Annee || item.Moy_SEM || "--";
            const displayName = getDisplayName(item, mappings[codeKey]);

            const props = {
              item: { ...item, noteVal, gradeStr, code: codeKey },
              name: displayName,
              theme,
              styles,
              category: selectedCategory,
              onStatsPress: handleStatsPress,
              isGradePrivacyEnabled,
              studentNiveau,
            };

            const key = `${selectedCategory}_${index}`;
            if (selectedCategory === "currentElems" || selectedCategory === "allElems") return <NoteElementItem key={key} {...props} />;
            if (selectedCategory === "currentMods" || selectedCategory === "allMods") return <NoteModuleItem key={key} {...props} />;
            return <NoteSummaryItem key={key} {...props} />;
          })
        )}
      </ScrollView>

      <Modal visible={statsModalVisible} transparent={true} animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.statsModal}>
            <ScrollView>
              <View style={styles.statsHeader}>
                <Text style={styles.statsTitle}>{statsModalTitle}</Text>
                <TouchableOpacity onPress={() => setStatsModalVisible(false)}>
                  <X size={24} color={theme.text} />
                </TouchableOpacity>
              </View>

              {statsLoading ? (
                <ActivityIndicator color={theme.accent} style={{ marginVertical: 20 }} />
              ) : statsData ? (
                <View>
                  {Object.entries(statsData as Record<string, any>).map(([key, value], index) => {
                    const important = isImportantStat(key);
                    const numValue = typeof value === 'number' ? value : null;
                    let valueColor = theme.accent;

                    if (important && numValue !== null) {
                      valueColor = numValue < getPassingThreshold(studentNiveau) ? "#FF6B6B" : "#6BCB77";
                    }

                    return (
                      <View key={index} style={styles.statsRow}>
                        <Text style={styles.statsLabel}>{formatStatLabel(key)}</Text>
                        <Text style={[styles.statsValue, { color: valueColor }]}>
                          {numValue !== null
                            ? Number.isInteger(numValue)
                              ? numValue
                              : numValue.toFixed(2)
                            : value || "N/A"}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              ) : (
                <Text style={[styles.dataMeta, { marginVertical: 20, textAlign: "center" }]}>Aucune statistique disponible</Text>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}
