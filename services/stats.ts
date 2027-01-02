import { schoolAppClient } from "../api/client";
import { Element, Module, Semestre, Annee } from "schoolapp";
import { isNetworkAvailable } from "./connectivity";
import { buildStatsCacheKey, getCachedStats, setCachedStats } from "./cache";

export type StatsKind = "element" | "module" | "semester" | "year";
export type StatsEvalType = "cc" | "ex" | "tp" | "rat" | "moy" | "sem" | "year";

const STAT_LABELS: Record<string, string> = {
  Votre_note: "Votre note",
  Moyenne_promo: "Moyenne promo",
  Max: "Maximum",
  Min: "Minimum",
  Ecart_type: "Écart-type",
  Effectif: "Effectif",
  Votre_classement: "Votre classement",
};

export function formatStatLabel(key: string): string {
  return STAT_LABELS[key] ?? key.replace(/_/g, " ");
}

export function isImportantStat(key: string): boolean {
  return key === "Votre_note" || key === "Moyenne_promo" || key === "Votre_classement";
}

function statKey(kind: StatsKind, item: any, evalType: StatsEvalType): string {
  const code =
    item?.CodeElem ?? item?.CodeMod ?? item?.Semestre ?? item?.Niveau ?? "";
  const au = item?.AU ?? null;
  return buildStatsCacheKey(kind, String(code), au ? String(au) : null, evalType);
}

function findSummaryMatch<T extends object>(
  list: T[],
  item: any,
  fields: string[]
): T | null {
  if (!Array.isArray(list) || !item) return null;
  return (
    list.find((entry) =>
      fields.every(
        (field) =>
          item[field] === undefined ||
          item[field] === null ||
          String((entry as any)[field]) === String(item[field])
      )
    ) ?? null
  );
}

function hasStatValue(item: any, evalType: "cc" | "ex" | "tp" | "rat" | "moy"): boolean {
  const note =
    evalType === "cc"
      ? item?.CC
      : evalType === "ex"
        ? item?.EX
        : evalType === "tp"
          ? item?.TP
          : evalType === "rat"
            ? item?.RAT
            : item?.Moy;
  return note !== null && note !== undefined && note !== "";
}

function findCandidates<T extends object>(
  list: T[],
  codeField: string,
  code: unknown,
  au: unknown
): T[] {
  if (!Array.isArray(list) || code === undefined || code === null) return [];
  const targetCode = String(code);
  const targetAu = au === undefined || au === null ? null : String(au);
  return list.filter(
    (item) =>
      String((item as any)[codeField]) === targetCode &&
      (!targetAu || String((item as any).AU) === targetAu)
  );
}

async function getElementStats(item: any, evalType: StatsEvalType) {
  const method = (
    { cc: "ccStats", ex: "exStats", tp: "tpStats", rat: "ratStats", moy: "moyStats" } as const
  )[evalType as "cc" | "ex" | "tp" | "rat" | "moy"];
  if (typeof method !== "string") return null;

  // The portal stats endpoint requires the student's own grade for the
  // requested evaluation, so only items carrying that grade can return stats.
  // Current-semester elements are absent from getElemNote().
  const historical = (await schoolAppClient.getElemNote()) as Element[];
  let candidates = findCandidates(historical, "CodeElem", item.CodeElem, item.AU);
  if (!candidates.some((elem) => hasStatValue(elem, evalType as any))) {
    const current = (await schoolAppClient.getCurrentElemNote()) as Element[];
    candidates = candidates.concat(
      findCandidates(current, "CodeElem", item.CodeElem, item.AU)
    );
  }

  for (const elem of candidates) {
    if (!hasStatValue(elem, evalType as any)) continue;
    if (typeof (elem as any)[method] !== "function") continue;
    const stats = await (elem as any)[method]();
    if (stats && Object.keys(stats).length > 0) return stats;
  }
  return null;
}

async function getModuleStats(item: any) {
  const historical = (await schoolAppClient.getModNote()) as Module[];
  let candidates = findCandidates(historical, "CodeMod", item.CodeMod, item.AU);
  if (!candidates.some((mod) => hasStatValue(mod, "moy"))) {
    const current = (await schoolAppClient.getCurrentModNote()) as Module[];
    candidates = candidates.concat(
      findCandidates(current, "CodeMod", item.CodeMod, item.AU)
    );
  }

  for (const mod of candidates) {
    if (!hasStatValue(mod, "moy")) continue;
    if (typeof (mod as any).stats !== "function") continue;
    const stats = await (mod as any).stats();
    if (stats && Object.keys(stats).length > 0) return stats;
  }
  return null;
}

async function getSemesterStats(item: any) {
  const semestres = (await schoolAppClient.getSemestre()) as Semestre[];
  const sem = findSummaryMatch(semestres, item, ["Semestre", "Niveau", "Filiere", "AU"]);
  return sem && typeof (sem as any).stats === "function"
    ? await (sem as any).stats()
    : null;
}

async function getYearStats(item: any) {
  const annees = (await schoolAppClient.getAnnee()) as Annee[];
  const an = findSummaryMatch(annees, item, ["Niveau", "Filiere", "AU"]);
  return an && typeof (an as any).stats === "function"
    ? await (an as any).stats()
    : null;
}

/**
 * Fetch ranking / statistics for a grade item, with an offline cache fallback.
 * Never triggers auth logout: stats are supplementary data.
 */
export async function fetchItemStats(
  kind: StatsKind,
  item: any,
  evalType: StatsEvalType
): Promise<Record<string, unknown> | null> {
  if (!item) return null;
  const key = statKey(kind, item, evalType);
  const cached = await getCachedStats(key);

  if (!(await isNetworkAvailable())) return cached;

  try {
    let stats: Record<string, unknown> | null = null;
    if (kind === "element") stats = await getElementStats(item, evalType);
    else if (kind === "module") stats = await getModuleStats(item);
    else if (kind === "semester") stats = await getSemesterStats(item);
    else if (kind === "year") stats = await getYearStats(item);

    if (stats && Object.keys(stats).length > 0) {
      await setCachedStats(key, stats);
      return stats;
    }
  } catch (error) {
    console.warn("[Stats] Fetch failed, using cache if available:", error);
  }
  return cached;
}
