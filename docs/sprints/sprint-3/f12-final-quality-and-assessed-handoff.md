# F12 — Final quality and assessed handoff

Status: partial verification recorded on `t3/c0c07d5e`. Local integrated AC-F12-1 checks passed at `196dd8fc475b90c3e232eb2b26a78a6454bbef90` (`196dd8f`); live Cloud Run deployment check, AC-F12-2 ([#19](https://github.com/thrxpt/habitarc/issues/19)), AC-F12-3 (independent partner UAT), and AC-F12-4 ([#22](https://github.com/thrxpt/habitarc/issues/22)) remain PENDING.

Sprint 3. FR-12, NFR-01–08. Depends on all required features plus independent UAT and the separate maintenance exercise. Owner A leads final QA/evidence; B leads release packaging; both present together.

Read the [SRS](../../srs.md), [System-Level SDS](../../system-sds.md), [feature inventory](../../features.md), [traceability matrix](../../traceability.md), [sprint plan](../plan.md), and [shared verification and Definition of Done](../README.md).

## Acceptance criteria and Software Test Specification

| AC / planned STS | Level | Setup and action | Required outcome |
| --- | --- | --- | --- |
| AC-F12-1 / STS-F12-1 | System + accessibility + performance | Run final-commit regression, access matrix, viewport/keyboard/zoom checks, automated accessibility, and the specified load workload | Compare actual counts/measurements to every NFR target; no required skipped test or undisclosed incomplete feature |
| AC-F12-2 / STS-F12-2 | Recovery/system | Restore a recent backup to isolated storage, time it, verify sample IDs/amounts and auth/account setup | Restore within NFR-06 target; assessed database untouched; recovery point and restoration duration recorded |
| AC-F12-3 / STS-F12-3 | Independent acceptance | Partner team executes at least normal, boundary, role/ownership, and history/persistence cases; re-test accepted fixes and maintenance impacts | Named independent testers, expected/actual outcomes, defect links, and fixed/re-tested release IDs; developer self-checks do not substitute |
| AC-F12-4 / STS-F12-4 | Release/evidence review | Review final traceability/DoD, deploy immutable accepted release, inspect PDF and ≤4-minute video access | All baseline features accounted for; final evidence matches deployed commit; both students present together; no credentials exposed; access retained through grading |

## Issue #18 integrated verification (AC-F12-1)

- **Issue**: [#18](https://github.com/thrxpt/habitarc/issues/18) (_Verify integrated access, accessibility and performance targets_)
- **Tested implementation commit**: `196dd8fc475b90c3e232eb2b26a78a6454bbef90` (`196dd8f`, branched from `858dbc3` on `t3/c0c07d5e`; initial verification harness committed in `1c4047b`)
- **Date**: 2026-12-09
- **Environment**: PostgreSQL 17.10 (`postgres:17-alpine`, local Docker port `55432`), Node.js `v26.13.1`, Bun `1.4.4`, Vite+ `v1.6.0` (Vite `v8.3.7`, Rolldown `v1.2.18`, Vitest `v5.1.0`, Oxfmt `v0.78.0`, Oxlint `v1.93.0`), Playwright Chromium, `@axe-core/playwright` `4.14.1`

### 1. Final-commit suite and hidden-skip check

All verification commands below ran against `196dd8fc475b90c3e232eb2b26a78a6454bbef90`:

| Check | Command | Outcome | Counts / notes |
| --- | --- | --- | --- |
| Format, lint, type-aware lint | `vp check` | PASS | 159 files formatted; 0 warnings, lint errors, or type errors across 93 checked files |
| TypeScript | `vp run typecheck` | PASS | `tsc --noEmit` exited 0 |
| Drizzle schema check | `vp exec drizzle-kit check` | PASS | Schema consistent with migrations |
| Release script & Cloud Run smoke tests | `bash -n deploy/deploy.sh deploy/release.sh && bash deploy/tests/test-release.sh && python3 -m unittest discover -s deploy/tests -p 'test_smoke.py'` | PASS | Portal release contract checks passed; 10 Python unit tests `OK` (`0.538s`; unauthenticated mock logs `SKIP login: optional smoke credentials not configured` when live smoke credentials are absent) |
| Unit, component, and HTTP integration suites | `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp test --run --passWithNoTests=false` | PASS | 17 files, 145 tests passed, 0 failed, 0 skipped (`10.90s`) |
| End-to-end & accessibility suite | `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp run test:e2e` | PASS | 13 tests passed across 1 worker, 0 failed, 0 skipped (`35.6s`, against `vp dev` via `e2e/server.ts`) |
| Production app bundle | `vp run build` | PASS | Client (2,430 modules) and server (205 modules) built cleanly into `dist/` |
| Production container build & boot verification | `docker build --build-arg REVISION="$(git rev-parse HEAD)" --tag habitarc:verify . && vp run test:image` | PASS | `release-tests/image.test.ts`: 1 file, 1 test passed (`6.56s`) |
| Production access matrix & 5-minute load benchmark | `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp run verify:performance` | PASS | 43 production access checks `PASS`; 51,619 warm requests, 0 unexpected errors, read p95 `14.42 ms`, write p95 `13.75 ms` |

- **Hidden skip/disable scan**: Searched `tests/`, `e2e/`, `release-tests/`, and `deploy/tests/` for `.skip`, `.only`, `.todo`, `.fixme`, `xit(`, `xtest(`, `describe.skip`, and `test.skip` (`0` matches).

#### Vitest file breakdown (17 files, 145 tests)

- `tests/access-matrix.integration.test.ts` (1 test)
- `tests/account-date-refresh.test.tsx` (1 test)
- `tests/account-screen.test.tsx` (7 tests)
- `tests/auth.integration.test.ts` (18 tests)
- `tests/entries.integration.test.ts` (23 tests)
- `tests/entries.unit.test.ts` (9 tests)
- `tests/habits.integration.test.ts` (30 tests)
- `tests/operator-error.unit.test.ts` (3 tests)
- `tests/performance-metrics.unit.test.ts` (4 tests)
- `tests/reports.unit.test.ts` (3 tests)
- `tests/templates.integration.test.ts` (5 tests)
- `tests/templates.unit.test.ts` (4 tests)
- `tests/tracking.unit.test.ts` (5 tests)
- `tests/workspace-habits.test.tsx` (18 tests)
- `tests/workspace-report.test.tsx` (1 test)
- `tests/workspace-templates.test.tsx` (7 tests)
- `tests/workspace-today.test.tsx` (6 tests)

### 2. Integrated access, origin, session, header, and throttle verification

- **All 18 exported server functions (`src/server/functions.ts`)**: `getIdentity`, `getWorkspace`, `listTemplates`, `createTemplate`, `updateTemplate`, `archiveTemplate`, `listHabits`, `createHabit`, `reviseGoal`, `archiveHabit`, `setReminder`, `getToday`, `getTrackingWorkspace`, `getHistory`, `getReport`, `createEntry`, `updateEntry`, and `deleteEntry`.
- **Development HTTP matrix (`tests/access-matrix.integration.test.ts`)**:
  - Verifies anonymous calls, wrong-role calls (Participant calling Program Manager template endpoints; Program Manager calling Participant Habit/Entry/History/Report endpoints), cross-Participant `habitId`/`entryId` targeting, and spoofed `participantId` inputs against an isolated PostgreSQL database and live `vp dev` server.
  - Verifies origin and HTTP protections: missing/cross-origin `POST` rejections, `sec-fetch-site: cross-site` blocking, `GET`-to-`POST` method rejection, `POST /api/auth/get-session`, cross-origin `sign-in/email`, security headers, disabled Better Auth paths (`/api/auth/sign-up/email`), revoked session invalidation for both roles, database state invariance across unauthorized mutations (zero changes to templates, habits, entries, or unauthorized `mutation_receipt` rows), and the 10-attempt per-minute login rate limit returning HTTP `429`.
- **Compiled production HTTP matrix (`scripts/verify-performance.ts`)**:
  - Executes `43` HTTP checks directly against `node node_modules/srvx/bin/srvx.mjs --prod ... dist/server/server.js` (`NODE_ENV=production`) using the compiled Seroval `_serverFn` IDs, covering all 18 server functions anonymously/wrong-role/cross-participant, SSR route responses (`/habits/$habitId/history` `401`, `/reports?habitId=...` `401`/`403`/`404`), disabled `/api/auth/sign-up/email` (`404`), and revoked sign-out session (`401`). All `43` checks passed.
- **Note**: Live Cloud Run IAP/HTTPS ingress checks remain outside local scope until deployment review ([#22](https://github.com/thrxpt/habitarc/issues/22)).

### 3. Accessibility, keyboard navigation, responsive (360px / 1280px), and 200% zoom checks

- **Test specification**: `e2e/accessibility-responsive.spec.ts` running Chromium with `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`).
- **Scope note**: Playwright E2E runs against `vp dev` (`e2e/server.ts`) as configured by `playwright.config.ts`; production HTML/SSR and bundle integrity are separately exercised by `vp run build`, `scripts/verify-performance.ts`, and `release-tests/image.test.ts`.
- **Journeys & viewports exercised end-to-end by keyboard**:
  - Anonymous sign-in screen and anonymous `401` `/reports` unavailability view (`1280x800`).
  - Program Manager workspace (`1280x800` & `360x800`): template creation, validation errors, edit/archive confirmation, and sign-out.
  - Participant workspace (`360x800` & `1280x800`): empty-state workspace, starting Habits, inline `aria-invalid` validation errors, Reminder save/validation, Goal Revision, Archive confirmation (verifying focus moves to `Cancel`), and multi-day Today/History/Progress Report navigation.
  - History and Progress Report screens (`360x800` & `1280x800`): entry correction validation (`Amount (minutes)`), entry deletion confirmation/cancel focus restoration, keyboard `<select>` filtering (`30 calendar dates`), `1,000,000 counts` display, and `Daily activity` table/text progress indicators.
  - `200%` browser zoom (`640x400` CSS viewport at `deviceScaleFactor: 2`) including an open `Add entry` form, History route, and Progress Report route.
  - `200%` root text resize (`html { font-size: 200% !important; }` at `1280x800`) across workspace (with open `Add entry` form), History, and Progress Report routes.
- **Automated & manual assertions on every screen/state**:
  - `@axe-core/playwright`: `0` serious or critical violations across all checked routes and states.
  - Zero unnamed `<fieldset>` elements (`legend`-backed `FieldSet` preserved for multi-control groups such as `Schedule`).
  - Zero page horizontal overflow (`scrollWidth <= clientWidth` at `360px`, `1280px`, `200%` zoom, and `200%` root text resize; wide report table scrolls inside its own `overflow-x-auto` container).
  - Manual/interactive inspections verified in code and Chromium: visible `:focus-visible` outlines (`>= 2 px` computed outline width), label/error `aria-describedby` and `role="alert"` announcement, `min-h-6` target height on workspace/report/history links, `Habit history · Habitarc` route title, text/tabular equivalents alongside `<progress>` bars (`aria-valuetext` + explicit summary totals + `Daily activity` table), and no transient contrast drop on form re-enable.
- **Findings and fixes landed for `#18`**:
  - Replaced `<fieldset>` in `Field` (`src/components/ui/field.tsx`) with `<div data-slot="field">` so single inputs are not wrapped in unnamed fieldsets (resolving the open Sprint 1 accessibility gate; `tests/account-screen.test.tsx` updated accordingly).
  - Deepened `--ring` from `#648b72` to `#3d6b52` with `3 px` `:focus-visible` offset in `src/styles.css`, and updated focus outlines across `button.tsx`, `input.tsx`, `checkbox.tsx`, `template-form.tsx`, `template-library.tsx`, and `report-panel.tsx`.
  - Replaced `transition-all` with `transition-colors` in `src/components/ui/button.tsx` (eliminated transient `3.75:1` contrast violation flagged by `axe-core` while re-enabling after submit) and switched fixed button/select heights to `h-auto min-h-*` with wrapping (`whitespace-normal`).
  - Added `"Skip to main content"` (`#main-content`) and `flex-wrap` header layout in `src/components/account-shell.tsx`; added `wrap-anywhere` on headings/titles in `page-heading.tsx`, `today-panel.tsx`, `habit-list.tsx`, and `template-library.tsx`.
  - Wrapped `DailyActivity` table in `overflow-x-auto` (`src/components/report-panel.tsx`), added `"Habit history · Habitarc"` title (`src/routes/habits.$habitId.history.tsx`), added client validation with `noValidate` + `FieldError` in `EntryCorrectionForm` (`src/components/history-panel.tsx`), and applied `min-h-6` link targets across navigation/action links.

### 4. Performance and 5-minute load benchmark (production build)

- **Command**: `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp run verify:performance`
- **Server under test**: `node node_modules/srvx/bin/srvx.mjs --prod --host 127.0.0.1 --port <port> --static ../client dist/server/server.js` (`NODE_ENV=production`) backed by an isolated PostgreSQL 17.10 database (isolated database created via `TEST_DATABASE_URL` with Drizzle migrations applied and `ANALYZE` run after seeding).
- **Workload & seeded row counts**:
  - `10` concurrent authenticated Participant workers, `10` Habits per Participant (`+1` setup/access Habit -> `101` total Habits, `101` Goal Revisions, `10` Activity Templates, `12` Users), `10,000` seeded entries per Habit (`1,000,001` total rows in `activity_entry`, seeded in `8,942 ms`), `5 s` warmup, `300 s` warm measurement window, `50 ms` think time between requests per worker.
- **Cold first-use timings (separate from warm measurement window)**:
  - Server startup to ready: `509.31 ms`
  - Anonymous `GET /`: `401.7 ms`
  - `POST /api/auth/sign-in/email`: `69.01 ms`
  - Authenticated `GET /`: `28.21 ms`
  - First `getTrackingWorkspace`: `7.11 ms`
  - First `getHistory`: `15.6 ms`
  - First `getReport` (30 days): `8.09 ms`
  - First `createEntry`: `7.04 ms`
- **Warm 5-minute summary (`NFR-05` target: warm p95 <= `1,000 ms`, zero unexpected errors)**:
  - **Total requests**: `51,619` (`0` unexpected errors)
  - **Warm reads (`36,132`)**: `min 0.94 ms` · `p50 7.09 ms` · `p95 14.42 ms` · `p99 18.98 ms` · `max 88.46 ms` (**PASS**)
  - **Warm writes (`15,487`)**: `min 2.58 ms` · `p50 6.86 ms` · `p95 13.75 ms` · `p99 17.65 ms` · `max 87.93 ms` (**PASS**)

| Operation | Kind | Count | Min (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
| --- | --- | --: | --: | --: | --: | --: | --: |
| `listTemplates` | Read | 5,161 | 0.94 | 1.98 | 5.93 | 9.44 | 19.07 |
| `listHabits` | Read | 5,162 | 2.35 | 5.58 | 11.48 | 15.62 | 32.50 |
| `getToday` | Read | 5,162 | 2.59 | 6.34 | 12.22 | 15.72 | 77.91 |
| `getTrackingWorkspace` | Read | 5,161 | 3.44 | 7.38 | 14.10 | 18.60 | 75.33 |
| `getHistory` | Read | 5,161 | 7.40 | 11.67 | 19.08 | 23.37 | 88.46 |
| `getReport_7d` | Read | 5,162 | 4.98 | 7.64 | 12.31 | 15.31 | 80.15 |
| `getReport_30d` | Read | 5,163 | 4.81 | 7.98 | 13.11 | 15.90 | 39.97 |
| `createEntry` | Write | 5,163 | 2.84 | 7.16 | 13.94 | 17.99 | 82.70 |
| `updateEntry` | Write | 5,160 | 3.36 | 7.78 | 14.96 | 18.99 | 87.93 |
| `deleteEntry` | Write | 5,156 | 2.58 | 5.68 | 11.27 | 15.04 | 77.06 |
| `setReminder` | Write | 8 | 4.09 | 5.28 | 9.75 | 9.75 | 9.75 |

## Verification ledger

| Requirement ID | Feature/AC/STS | Actual test file/name or measurement | Execution status | Commit | Evidence | Tester | Date |
| --- | --- | --- | --- | --- | --- | --- | --- |
| FR-12 / NFR-01–08 | AC-F12-1 / STS-F12-1 | `vp check`, `vp run typecheck`, `vp exec drizzle-kit check`, deploy contract + `test_smoke.py` (10 tests), `vp test --run` (17 files, 145 tests), `vp run test:e2e` (13 tests including `e2e/accessibility-responsive.spec.ts`), `vp run test:image` (1 test), `vp run verify:performance` (43 prod access checks, 51,619 reqs, read p95 `14.42 ms`, write p95 `13.75 ms`, 0 errors) | PASS (local integrated release; live Cloud Run ingress pending #22) | `196dd8f` | [tests/access-matrix.integration.test.ts](../../../tests/access-matrix.integration.test.ts), [e2e/accessibility-responsive.spec.ts](../../../e2e/accessibility-responsive.spec.ts), [scripts/verify-performance.ts](../../../scripts/verify-performance.ts), [scripts/performance-metrics.ts](../../../scripts/performance-metrics.ts) | Owner A (automated + Chromium) | 2026-12-09 |
| NFR-06 | AC-F12-2 / STS-F12-2 | Isolated backup restoration drill ([#19](https://github.com/thrxpt/habitarc/issues/19)) | PLANNED / PENDING | — | — | — | — |
| FR-12 | AC-F12-3 / STS-F12-3 | Independent partner team UAT execution & re-test | PLANNED / PENDING | — | — | — | — |
| FR-12 | AC-F12-4 / STS-F12-4 | Final traceability/DoD review, live Cloud Run release & video/PDF grading package ([#22](https://github.com/thrxpt/habitarc/issues/22)) | PLANNED / PENDING | — | — | — | — |
