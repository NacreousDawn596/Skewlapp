import { Platform } from "react-native";
import { schoolAppClient } from "../api/client";
import { queryClient } from "./queryClient";
import { isNetworkAvailable } from "./connectivity";
import {
  addFetchedNameTargets,
  buildModuleTargets,
  findUnresolvedCodes,
  getCalculatorCacheState,
  getAllCachedModuleNames,
  getCachedData,
  getCachedElementNames,
  getFetchedNameTargets,
  setCachedElementNames,
  setUnresolvedNameCodes,
} from "./cache";

const MAX_NEW_TARGETS_PER_RUN = 30;
const MAX_CONSECUTIVE_FAILURES = 3;
const TARGET_CONCURRENCY = Platform.OS === "web" ? 5 : 2;

let activeResolve: Promise<Record<string, string>> | null = null;

/** Map code -> name from the portal's study-plan payload. */
export function collectModuleNames(
  modulesObj: unknown,
  mapping: Record<string, string>
): void {
  if (!modulesObj || typeof modulesObj !== "object") return;
  for (const [modCode, modData] of Object.entries(
    modulesObj as Record<string, any>
  )) {
    if (!modData) continue;
    const moduleName =
      modData.intitule || modData.Intitule || modData.name || modData.Name;
    if (moduleName) mapping[modCode] = String(moduleName);

    if (Array.isArray(modData.elements)) {
      for (const elem of modData.elements) {
        if (!elem) continue;
        const elementName =
          elem.intitule || elem.Intitule || elem.name || elem.Name;
        if (elem.code && elementName) mapping[elem.code] = String(elementName);
      }
    }
  }
}

/** Names already known offline: study plans, calculator data, absence summaries. */
async function collectCachedNames(): Promise<Record<string, string>> {
  const names: Record<string, string> = {
    ...(await getAllCachedModuleNames()),
    ...((await getCalculatorCacheState())?.elementNames ?? {}),
  };

  const absences = (await getCachedData("absences")) as any;
  for (const row of absences?.summary ?? []) {
    if (row?.CodeElem && row?.Intitule) {
      names[row.CodeElem] = String(row.Intitule).trim();
    }
  }
  return names;
}

/** Filières to resolve: the student's own first, then every known filière. */
async function collectFilieres(userFiliere: string | null): Promise<string[]> {
  const filieres = new Set<string>();
  if (userFiliere) filieres.add(userFiliere);

  const cachedFilieres = (await getCachedData("filieres")) as any[];
  if (Array.isArray(cachedFilieres)) {
    for (const f of cachedFilieres) {
      if (f?.Code) filieres.add(String(f.Code));
    }
  }

  const calcState = await getCalculatorCacheState();
  const calcFilieres = calcState?.filieres as any[];
  if (Array.isArray(calcFilieres)) {
    for (const f of calcFilieres) {
      if (f?.Code) filieres.add(String(f.Code));
    }
  }
  return Array.from(filieres);
}

function buildTargets(filieres: string[], userFiliere: string | null): string[] {
  const ordered = userFiliere
    ? [userFiliere, ...filieres.filter((f) => f !== userFiliere)]
    : filieres;
  const targets: string[] = [];
  for (const f of ordered) {
    for (const target of buildModuleTargets(f)) {
      targets.push(target);
    }
  }
  return targets;
}

/**
 * Load the full element/module name map — cached names first, then any
 * (niveau, filière, semestre) study plan that has never been fetched. Safe to
 * call offline: it never throws and always returns what is already known.
 */
export function resolveElementNames(
  userFiliere: string | null,
  items?: unknown
): Promise<Record<string, string>> {
  if (activeResolve) return activeResolve;

  activeResolve = (async () => {
    const cachedNames = await getCachedElementNames();
    const mapping: Record<string, string> = {
      ...(await collectCachedNames()),
      ...cachedNames,
    };

    try {
      if (await isNetworkAvailable()) {
        const filieres = await collectFilieres(userFiliere);
        const fetched = new Set(await getFetchedNameTargets());
        const pending = buildTargets(filieres, userFiliere)
          .filter((target) => !fetched.has(target))
          .slice(0, MAX_NEW_TARGETS_PER_RUN);

        const completed: string[] = [];
        let consecutiveFailures = 0;
        let cursor = 0;
        let stopped = false;

        const publish = async () => {
          const snapshot = { ...mapping };
          await setCachedElementNames(snapshot);
          queryClient.setQueryData(["cached_element_names"], snapshot);
          if (userFiliere) {
            queryClient.setQueryData(["global_name_mappings", userFiliere], snapshot);
            queryClient.setQueryData(["absence_name_mappings", userFiliere], snapshot);
          }
        };

        const worker = async () => {
          while (!stopped) {
            const i = cursor++;
            if (i >= pending.length) return;
            const target = pending[i];
            const [niveau, filiere, semestre] = target.split("|");
            try {
              const modulesObj = await schoolAppClient.getModules(
                niveau,
                filiere,
                semestre
              );
              collectModuleNames(modulesObj, mapping);
              completed.push(target);
              consecutiveFailures = 0;
              await publish();
            } catch {
              consecutiveFailures += 1;
              // The portal being unreachable is not per-target — stop early
              // instead of stalling on 30 sequential timeouts.
              if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) stopped = true;
            }
          }
        };

        await Promise.all(
          Array.from(
            { length: Math.min(TARGET_CONCURRENCY, pending.length) },
            () => worker()
          )
        );

        if (completed.length > 0) {
          await addFetchedNameTargets(completed);
        }
      }
    } catch (error) {
      console.warn("[Names] Resolution skipped:", error);
    }

    if (Object.keys(mapping).length > 0) {
      await setCachedElementNames(mapping);
    }

    if (items !== undefined) {
      await setUnresolvedNameCodes(findUnresolvedCodes(items, mapping));
    }

    return mapping;
  })();

  return activeResolve.finally(() => {
    activeResolve = null;
  });
}
