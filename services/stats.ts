import { schoolAppClient } from "../api/client";
import { Element, Module, Semestre, Annee } from "schoolapp";
import { isNetworkAvailable } from "./connectivity";
import { buildStatsCacheKey, getCachedStats, setCachedStats } from "./cache";

export type StatsKind = "element" | "module" | "semester" | "year";
export type StatsEvalType = "cc" | "ex" | "tp" | "moy" | "sem" | "year";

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

function findByCodeAndAu<T extends object>(
  list: T[],
  codeField: string,
  code: unknown,
  au: unknown
): T | null {
  if (!Array.isArray(list) || code === undefined || code === null) return null;
  const targetCode = String(code);
  const targetAu = au === undefined || au === null ? null : String(au);
  const byCode = list.filter((item) => String((item as any)[codeField]) === targetCode);
  if (byCode.length === 0) return null;
  return (
    (targetAu
      ? byCode.find((item) => String((item as any).AU) === targetAu)
      : undefined) ?? byCode[0]
  );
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

async function getElementStats(item: any, evalType: StatsEvalType) {
  // Use the complete history list (not getCurrentElemNote) so past elements
  // carry their own AU/CC/EX/TP/Moy values required by the stats endpoint.
  const elems = (await schoolAppClient.getElemNote()) as Element[];
  const elem = findByCodeAndAu(elems, "CodeElem", item.CodeElem, item.AU);
  if (!elem) return null;
  const method = (
    { cc: "ccStats", ex: "exStats", tp: "tpStats", moy: "moyStats" } as const
  )[evalType as "cc" | "ex" | "tp" | "moy"];
  return typeof method === "string" && typeof (elem as any)[method] === "function"
    ? await (elem as any)[method]()
    : null;
}

async function getModuleStats(item: any) {
  const mods = (await schoolAppClient.getModNote()) as Module[];
  const mod = findByCodeAndAu(mods, "CodeMod", item.CodeMod, item.AU);
  return mod && typeof (mod as any).stats === "function"
    ? await (mod as any).stats()
    : null;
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
