import { describe, it, expect } from "vitest";
import {
  normalizeProfileKey,
  readProfileField,
  getAcademicIdentity,
  formatSectionGroupe,
} from "../services/profileInfo";
import type { UserProfile } from "../types/api";

function makeProfile(overrides: Record<string, unknown> = {}): UserProfile {
  return {
    basic_info: {
      photo_url: "",
      full_name: "Test Student",
      role: "student",
      welcome_message: "",
    },
    academic_info: {},
    administrative_info: {
      Code: "E12345",
      Filiere: "Génie Informatique",
      Niveau: "3A",
      Statut: "Actif",
      Section: "A",
      Groupe: "1",
      "Sous Groupe": "2",
    },
    personal_info: {},
    contact_info: {},
    family_info: {},
    ...overrides,
  } as UserProfile;
}

describe("normalizeProfileKey", () => {
  it("strips accents, case and punctuation", () => {
    expect(normalizeProfileKey("Filière :")).toBe("filiere");
    expect(normalizeProfileKey("Sous-Groupe")).toBe("sous groupe");
    expect(normalizeProfileKey("Niveau d'études")).toBe("niveau d etudes");
  });
});

describe("readProfileField", () => {
  it("finds fields in administrative_info", () => {
    const profile = makeProfile();
    expect(readProfileField(profile, "code")).toBe("E12345");
    expect(readProfileField(profile, "niveau")).toBe("3A");
    expect(readProfileField(profile, "section")).toBe("A");
  });

  it("accepts alternate portal spellings across sections", () => {
    const profile = makeProfile({
      administrative_info: {} as UserProfile["administrative_info"],
      academic_info: {
        "Niveau d'études": "2A",
        "Filière d'étude": "Génie Civil",
      },
    });
    expect(readProfileField(profile, "niveau")).toBe("2A");
    expect(readProfileField(profile, "filiere")).toBe("Génie Civil");
  });

  it("ignores placeholder values", () => {
    const profile = makeProfile({
      administrative_info: {
        Code: "E12345",
        Filiere: "Génie Informatique",
        Niveau: "-",
        Statut: "N/A",
        Section: "--",
        Groupe: "null",
        "Sous Groupe": "",
      },
    });
    expect(readProfileField(profile, "niveau")).toBeNull();
    expect(readProfileField(profile, "statut")).toBeNull();
    expect(readProfileField(profile, "section")).toBeNull();
  });

  it("handles a missing profile", () => {
    expect(readProfileField(null, "niveau")).toBeNull();
    expect(readProfileField(undefined, "filiere")).toBeNull();
  });
});

describe("getAcademicIdentity", () => {
  it("resolves the standard administrative block", () => {
    const identity = getAcademicIdentity(makeProfile());
    expect(identity).toEqual({
      code: "E12345",
      filiere: "Génie Informatique",
      niveau: "3A",
      section: "A",
      groupe: "1",
      sousGroupe: "2",
      statut: "Actif",
    });
    expect(formatSectionGroupe(identity)).toBe("A - 2");
  });

  it("splits a combined Section / Groupe header", () => {
    const profile = makeProfile({
      administrative_info: {
        Code: "E12345",
        Filiere: "Génie Informatique",
        Niveau: "3A",
        "Section / Groupe": "B / 4",
      } as unknown as UserProfile["administrative_info"],
    });
    const identity = getAcademicIdentity(profile);
    expect(identity.section).toBe("B");
    expect(identity.groupe).toBe("4");
  });

  it("falls back to groupe when there is no sous-groupe", () => {
    const profile = makeProfile({
      administrative_info: {
        Code: "E12345",
        Filiere: "Génie Informatique",
        Niveau: "3A",
        Groupe: "4",
      } as unknown as UserProfile["administrative_info"],
    });
    expect(formatSectionGroupe(getAcademicIdentity(profile))).toBe("4");
  });

  it("returns all nulls for a missing profile", () => {
    const identity = getAcademicIdentity(null);
    expect(identity.niveau).toBeNull();
    expect(identity.filiere).toBeNull();
    expect(formatSectionGroupe(identity)).toBeNull();
  });
});
