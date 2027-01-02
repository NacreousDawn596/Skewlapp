# Changelog

All notable changes to SkewlApp are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [5.1.5] - 2027-01-02

### Added
- Web app support through the Cloudflare Worker proxy (`worker/`), keeping the encrypted session and cache in localStorage and serving the exported SPA from the same deployment.
- RAT (`NoteRAT`) retake statistics for elements on both mobile and web, including `Element.ratStats()` in the patched `schoolapp` dependency.
- Semester and year summary cards now open their ranking statistics.

### Fixed
- Web logout now works: confirmation dialogs render in-app on web (where `Alert.alert` is a no-op), and the stored Worker session plus React Query caches are cleared on sign-out.
- Notes scrolling and card taps on Android: replaced the nested non-scrolling `FlatList` with directly mapped cards inside the main `ScrollView`.
- Element and module statistics now appear for graded current-semester items as well as historical ones on both mobile and web; stats queries no longer cache an empty result forever.

## [5.1.4] - 2027-01-01

### Fixed
- Offline use no longer logs you out: network failures are distinguished from expired sessions, and all screens (including the simulator) serve cached data while offline.
- Missing academic info on Home: Niveau and Section/Groupe are now resolved tolerantly from the portal profile (accent/case/variant header spellings).
- "Unknown" element/module names (history, not "en cours") are resolved by a shared, incremental, single-flight module-plan resolver seeded from cache.
- Tapping a historical Element/Module now shows real statistics (your note, promo average, ranking, min/max, standard deviation, class size), cached for offline reuse.
- Tab-spam / first-launch-after-login crash: removed refetch loops in Notes and Absences and dropped `LayoutAnimation` (Android experimental flag) across all tabs.
- Biometric lock: the sensor is now triggered once per lock (never stacked, never auto-reprompted after a cancel) and only when the app is active.

### Added
- `services/connectivity.ts`, `services/profileInfo.ts`, `services/nameResolver.ts`, `services/stats.ts` and tests for profile field resolution.

## [5.1.3] - 2026-11-05

### Fixed
- Resolved "Unknown" element/module names in Notes and Absences by fetching the full `(niveau, semestre)` module set instead of guessing from codes.
- Name cache is now cleared on logout (and re-fetched on next login), so names don't persist across accounts.

### Added
- The grade simulator now works fully offline (module structure and baseline marks are read from cache when offline).

## [5.1.1] - 2026-11-05

### Changed
- Removed Feddoul Salma from the credits.

## [5.1.0] - 2026-11-05

### Added
- **Notification deep-linking** — tapping a grade, absence, or sanction notification opens the relevant screen (works from foreground, background, and cold-start).
- **Grade trend chart** — visualizes semester averages directly in the Notes screen.
- **Grade simulator reset** — restore the portal's original grades with one tap.
- **"Follow system" theme** — the app can now follow the device's light/dark appearance.
- **Haptic feedback** — configurable enable/disable, intensity, and test feedback.
- **Scheduled academic-history refresh** — refreshes past results on an independent schedule (configurable, default **72 hours**) with notifications for newly published results.

### Changed
- Simulator now uses the correct ENSAM **RATT (rattrapage)** four-candidate formula, capped at 11/20.
- Passing thresholds now follow the academic level: **11/20 for 1A–2A**, **12/20 for 3A–5A**.
- Absence change detection now compares records by identity (detects justification changes without false positives from reordering).
- Last-sync timestamp now updates after every successful synchronization.
- Changing an interval to a smaller value now shows a warning before applying.

### Fixed
- RATT field mismatch (`RAT` vs `RATT`) in the simulator.
- Silent polling no longer leaves a stale "last updated" timestamp.
- Existing absence changes (e.g. `NON JUSTIFIÉE` → `JUSTIFIÉE`) now generate notifications.

### Removed
- Mock/developer environment and the hidden developer mode.
- Reverse goal-seek ("Objectif de moyenne").
- Unused dependencies (`expo-image-picker`, `expo-symbols`, `@expo/vector-icons`, `zustand`).

## [5.0.6] - 2026-10-19

### Added
- Virtual student ID card.
- Grade privacy masking and biometric lock.
- Mock server for development testing.

### Fixed
- Accumulated-cookies issue in the `schoolapp` package.
- Grade detection with comma decimals and grade initialization.
- Duplicate notification prevention.

---

**Author:** Aferiad Kamal — kamal@aferiad.com
