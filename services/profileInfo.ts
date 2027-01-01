import type { UserProfile } from "../types/api";

/** Collapse portal headers ("Filière :", "Sous-Groupe") to a lookup key. */
export function normalizeProfileKey(key: string): string {
  return key
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const MEANINGLESS = new Set(["", "-", "--", "n/a", "na", "null"]);

function cleanValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed || MEANINGLESS.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

const FIELD_ALIASES = {
  code: ["code", "code etudiant"],
  filiere: ["filiere", "filiere d etude", "filiere etude", "programme", "programme filiere", "specialite", "formation"],
  niveau: ["niveau", "niveau d etudes", "niveau d etude", "niveau academique", "niveau scolaire"],
  section: ["section"],
  groupe: ["groupe"],
  sousGroupe: ["sous groupe", "sous groupe de tp", "sous groupe td"],
  statut: ["statut", "statut etudiant"],
} as const;

type ProfileField = keyof typeof FIELD_ALIASES;

function collectSections(profile: UserProfile): Record<string, unknown>[] {
  const sections: Record<string, unknown>[] = [];
  for (const section of [
    profile.administrative_info,
    profile.academic_info,
    profile.personal_info,
    profile.basic_info,
    profile.contact_info,
    profile.family_info,
  ]) {
    if (section && typeof section === "object") sections.push(section);
  }
  return sections;
}

/** Find a profile field by any of its known portal spellings. */
export function readProfileField(
  profile: UserProfile | null | undefined,
  field: ProfileField
): string | null {
  if (!profile) return null;
  const aliases = new Set<string>(
    FIELD_ALIASES[field].map((a) => normalizeProfileKey(a))
  );

  for (const section of collectSections(profile)) {
    for (const [key, value] of Object.entries(section)) {
      if (!aliases.has(normalizeProfileKey(key))) continue;
      const cleaned = cleanValue(value);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

export interface AcademicIdentity {
  code: string | null;
  filiere: string | null;
  niveau: string | null;
  section: string | null;
  groupe: string | null;
  sousGroupe: string | null;
  statut: string | null;
}

/**
 * Resolve the academic identity shown on Home (and used for grade thresholds
 * and module name lookups). The portal's first table is parsed with raw
 * headers, but students don't all see the exact same spellings — e.g.
 * "Niveau" vs "Niveau d'études", "Sous Groupe" vs "Sous-Groupe" — so look up
 * fields tolerantly across all profile sections.
 */
export function getAcademicIdentity(
  profile: UserProfile | null | undefined
): AcademicIdentity {
  const identity: AcademicIdentity = {
    code: readProfileField(profile, "code") ?? profile?.administrative_info?.Code ?? null,
    filiere: readProfileField(profile, "filiere"),
    niveau: readProfileField(profile, "niveau"),
    section: readProfileField(profile, "section"),
    groupe: readProfileField(profile, "groupe"),
    sousGroupe: readProfileField(profile, "sousGroupe"),
    statut: readProfileField(profile, "statut"),
  };

  // Combined header such as "Section / Groupe" -> split its parts.
  if (profile && (!identity.section || !identity.groupe)) {
    for (const section of collectSections(profile)) {
      for (const [key, value] of Object.entries(section)) {
        const normalized = normalizeProfileKey(key);
        if (!normalized.includes("section") || !normalized.includes("groupe")) continue;
        const cleaned = cleanValue(value);
        if (!cleaned) continue;
        const [left, ...rest] = cleaned.split(/\s*[/-]\s*/);
        identity.section ??= left?.trim() || null;
        identity.groupe ??= rest.join(" / ").trim() || null;
        break;
      }
      if (identity.section && identity.groupe) break;
    }
  }

  return identity;
}

/** Human-readable "Section - Sous Groupe" (or whichever parts exist). */
export function formatSectionGroupe(identity: AcademicIdentity): string | null {
  const parts = [
    identity.section,
    identity.sousGroupe ?? identity.groupe,
  ].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(" - ") : null;
}
