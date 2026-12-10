# F12 — Final quality and assessed handoff

Local AC-F12-1 verification passed at commit `f9cb84bb1188de54e69e0e6c5c0d23e0db46419f` (`f9cb84b`) on branch `test/integrated-quality-verification`. Live Cloud Run ingress checks, live screen-reader UAT, AC-F12-2 ([#19](https://github.com/thrxpt/habitarc/issues/19)), independent partner UAT (AC-F12-3), and AC-F12-4 ([#22](https://github.com/thrxpt/habitarc/issues/22)) remain pending.

Sprint 3. FR-12, NFR-01–08. Depends on all required features plus independent UAT and the separate maintenance exercise. Owner A leads final QA/evidence; B leads release packaging; both present together.

Read the [SRS](../../srs.md), [System-Level SDS](../../system-sds.md), [feature inventory](../../features.md), [traceability matrix](../../traceability.md), [sprint plan](../plan.md), and [shared verification and Definition of Done](../README.md).

## Acceptance criteria and Software Test Specification

| AC / planned STS | Level | Setup and action | Required outcome |
| --- | --- | --- | --- |
| AC-F12-1 / STS-F12-1 | System + accessibility + performance | Run final-commit regression, access matrix, viewport/keyboard/zoom checks, automated accessibility, and the specified load workload | Compare actual counts/measurements to every NFR target; no required skipped test or undisclosed incomplete feature |
| AC-F12-2 / STS-F12-2 | Recovery/system | Restore a recent backup to isolated storage, time it, verify sample IDs/amounts and auth/account setup | Restore within NFR-06 target; assessed database untouched; recovery point and restoration duration recorded |
| AC-F12-3 / STS-F12-3 | Independent acceptance | Partner team executes at least normal, boundary, role/ownership, and history/persistence cases; re-test accepted fixes and maintenance impacts | Named independent testers, expected/actual outcomes, defect links, and fixed/re-tested release IDs; developer self-checks do not substitute |
| AC-F12-4 / STS-F12-4 | Release/evidence review | Review final traceability/DoD, deploy immutable accepted release, inspect PDF and ≤4-minute video access | All baseline features accounted for; final evidence matches deployed commit; both students present together; no credentials exposed; access retained through grading |

## Issue #18 integrated verification

Issue [#18](https://github.com/thrxpt/habitarc/issues/18) ran on commit `f9cb84bb1188de54e69e0e6c5c0d23e0db46419f` (`f9cb84b`) on `2026-12-10`. The test environment ran PostgreSQL `17.10` (`postgres:17-alpine`), Node.js `v26.13.1`, Bun `1.4.4`, Vite+ `v1.6.0` (Vitest `v5.1.0`, Oxfmt `v0.78.0`, Oxlint `v1.93.0`), Playwright Chromium (`1.65.1`), and `@axe-core/playwright` (`^4.14.1`).

### Suite runs on the tested commit

A grep scan across `tests/`, `e2e/`, `release-tests/`, and `deploy/tests/` for `.skip`, `.only`, `.todo`, `.fixme`, `xit(`, `xtest(`, `describe.skip`, and `test.skip` returned `0` matches.

| Check | Command | Result | Details |
| --- | --- | --- | --- |
| Format and lint | `vp check` | PASS | 159 files formatted, 0 errors or warnings across 93 files |
| TypeScript | `vp run typecheck` | PASS | `tsc --noEmit` exited 0 |
| Database schema | `vp exec drizzle-kit check` | PASS | Migrations match `src/server/schema.ts` |
| Deploy scripts and smoke suite | `bash -n deploy/deploy.sh deploy/release.sh && bash deploy/tests/test-release.sh && python3 -m unittest discover -s deploy/tests -p 'test_smoke.py'` | PASS | Portal checks passed and 10 Python unit tests ran in 0.534 s (mock unauthenticated path logs `SKIP login: optional smoke credentials not configured`) |
| Unit, UI, and integration tests | `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp test --run --passWithNoTests=false` | PASS | 17 files, 146 tests passed, 0 failed, 0 skipped in 11.09 s |
| End-to-end and accessibility suite | `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp run test:e2e` | PASS | 13 tests passed across 1 worker in 37.8 s against `vp dev` (`e2e/server.ts`) |
| Production build and Docker boot | `vp run build && docker build --build-arg REVISION="$(git rev-parse HEAD)" --tag habitarc:verify . && vp run test:image` | PASS | Client built in 305 ms, server built in 163 ms, and `release-tests/image.test.ts` passed (1 file, 1 test in 6.08 s) |
| Production access and load run | `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp run verify:performance` | PASS | 53 access checks passed, 52,141 warm requests in 300 s, 0 unexpected errors, read p95 15.16 ms, write p95 12.18 ms |

The 17 Vitest suites covered `tests/access-matrix.integration.test.ts` (1), `tests/account-date-refresh.test.tsx` (1), `tests/account-screen.test.tsx` (8), `tests/auth.integration.test.ts` (18), `tests/entries.integration.test.ts` (23), `tests/entries.unit.test.ts` (9), `tests/habits.integration.test.ts` (30), `tests/operator-error.unit.test.ts` (3), `tests/performance-metrics.unit.test.ts` (4), `tests/reports.unit.test.ts` (3), `tests/templates.integration.test.ts` (5), `tests/templates.unit.test.ts` (4), `tests/tracking.unit.test.ts` (5), `tests/workspace-habits.test.tsx` (18), `tests/workspace-report.test.tsx` (1), `tests/workspace-templates.test.tsx` (7), and `tests/workspace-today.test.tsx` (6).

### Access and session matrix

The HTTP matrix in `tests/access-matrix.integration.test.ts` tested all 18 exported server functions in `src/server/functions.ts` (`getIdentity`, `getWorkspace`, `listTemplates`, `createTemplate`, `updateTemplate`, `archiveTemplate`, `listHabits`, `createHabit`, `reviseGoal`, `archiveHabit`, `setReminder`, `getToday`, `getTrackingWorkspace`, `getHistory`, `getReport`, `createEntry`, `updateEntry`, and `deleteEntry`), the SSR routes (`/`, `/habits/$habitId/history`, and `/reports`), and `/api/auth/*` against an isolated PostgreSQL database and live `vp dev` server.

Those `vp dev` checks verified anonymous calls, wrong-role calls, cross-Participant `habitId` and `entryId` requests, spoofed `participantId` payloads, missing or foreign `origin` headers, `sec-fetch-site: cross-site`, `GET`-to-`POST` method mismatches on server functions, `POST /api/auth/get-session`, cross-origin `sign-in/email`, revoked sessions for both roles, disabled Better Auth paths (`/api/auth/sign-up/email`, `/api/auth/forget-password`, `/api/auth/request-password-reset`, `/api/auth/change-password`, `/api/auth/update-user`, and `/api/auth/delete-user`), security headers (`cache-control: no-store` and `x-content-type-options: nosniff`), untouched database rows after unauthorized mutations, and HTTP `429` throttling after 10 bad sign-in attempts.

Inside `scripts/verify-performance.ts`, `verifyProductionAccessMatrix` executed 53 HTTP checks against the compiled `NODE_ENV=production` `dist/server/server.js` server using its compiled Seroval `_serverFn` IDs. Those production checks verified anonymous `getIdentity` returning `null`, all 17 protected server functions anonymously (`401`), all 4 Program Manager checks as Participant (`403`), all 13 Participant checks as Program Manager (`403`, with `listTemplates` intentionally permitted for Participants), 8 cross-Participant requests (`404`), missing origin, foreign origin, and `sec-fetch-site: cross-site` (`403`), `no-store` and `nosniff` response headers on all 45 matrix calls, 4 SSR route checks (`401`, `401`, `403`, and `404`), disabled `/api/auth/sign-up/email` (`404`), revoked sign-out session (`401`), and HTTP `429` sign-in throttling on the 11th bad attempt. `GET`-to-`POST` method mismatches, additional disabled Better Auth routes, cross-origin `sign-in/email`, `POST /api/auth/get-session`, and SQL row-invariance assertions run only in `tests/access-matrix.integration.test.ts` against `vp dev`. Live Cloud Run IAP and HTTPS ingress checks wait on deployment review ([#22](https://github.com/thrxpt/habitarc/issues/22)).

### Accessibility and layout checks

`e2e/accessibility-responsive.spec.ts` tested keyboard navigation (`Tab`, `Enter`, and `Space` with sequential `Tab` traversal onto activated buttons, links, checkboxes, and selects while `.fill()` populates text inputs and `selectOption()` picks options where used), visible `:focus-visible` outlines (`>= 2 px`), layout reflow, and WCAG 2.2 AA rules in Chromium. Anonymous unavailable `/reports` and sign-in screens ran at `1280x800`. Program Manager template validation and creation ran at `1280x800` before switching to `360x800` for template edit cancel, template archive confirmation, and sign-out. Participant empty state, Habit creation, Today logging, Reminder setup, Goal Revision, and Habit Archive confirmation ran at `360x800` alongside a `1280x800` Participant workspace reflow check. History edits and deletion confirmation plus 30-day High Counts report filtering ran at `360x800`, followed by `1280x800` 7-day report filtering and History layout verification. Under 200% browser zoom (`640x400` CSS viewport at `deviceScaleFactor: 2`), the test opened `Add entry`, saved a `5 minutes` entry on Today, inspected History, and switched the report filter to `7 calendar dates`. Under 200% root text resize (`html { font-size: 200% !important; }` at `1280x800`), the test verified workspace with an open `Add entry` form, History, and Progress Report.

Because `playwright.config.ts` launches `e2e/server.ts`, Chromium checks ran against `vp dev` rather than the compiled `dist/server/server.js` bundle checked by `scripts/verify-performance.ts` and `release-tests/image.test.ts`. Across every checked screen and form state, `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) reported `0` critical or serious violations, `0` unnamed `<fieldset>` elements, and `scrollWidth <= clientWidth` across the page. Interactive assertions verified `aria-invalid="true"` paired with `aria-describedby` resolving to live `role="alert"` error elements on all six validated forms (`Sign in`, `Create Activity Template`, `Daily Target` and `Monday` weekday checkboxes on Habit setup, Today `Add entry`, `Reminder time`, and History `Edit entry`), `<progress>` `aria-valuetext` on both `"30 of 60 minutes (50%)"` and `"1,000,000 of 1,000,000 counts (100%)"`, focus restoration to `Cancel` on destructive confirmations, and accessible `Daily activity` table columns. Manual code review verified landmarks, labels, skip link markup, palette tokens, link target sizing, and focus restoration handlers, whereas a live human assistive-technology screen-reader pass with VoiceOver or NVDA has not yet been executed and remains open before final handoff.

Fixes landed across components and routes during `#18`:

- Replaced `<fieldset>` with `<div data-slot="field">` for single labeled inputs in [src/components/ui/field.tsx](../../../src/components/ui/field.tsx) while keeping `FieldSet` and `<legend>` for control groups, and updated [tests/account-screen.test.tsx](../../../tests/account-screen.test.tsx).
- Deepened `--ring` from `#648b72` to `#3d6b52` with a `3 px` focus offset in [src/styles.css](../../../src/styles.css) and applied `focus-visible:outline-3` across [button.tsx](../../../src/components/ui/button.tsx), [input.tsx](../../../src/components/ui/input.tsx), [checkbox.tsx](../../../src/components/ui/checkbox.tsx), [template-form.tsx](../../../src/components/template-form.tsx), [template-library.tsx](../../../src/components/template-library.tsx), and [report-panel.tsx](../../../src/components/report-panel.tsx).
- Changed `transition-all` to `transition-colors` on `Button` in [src/components/ui/button.tsx](../../../src/components/ui/button.tsx) to eliminate a transient `3.75:1` contrast violation after form submission, switched fixed control heights to `h-auto min-h-*`, and enabled wrapped button text.
- Added the `"Skip to main content"` link, wrapped header, and `useHydrated()` sign-out guard (`disabled={pending || !hydrated}`) in [account-shell.tsx](../../../src/components/account-shell.tsx) with an SSR regression test in [account-screen.test.tsx](../../../tests/account-screen.test.tsx), added `wrap-anywhere` on headings in [page-heading.tsx](../../../src/components/page-heading.tsx), [today-panel.tsx](../../../src/components/today-panel.tsx), [habit-list.tsx](../../../src/components/habit-list.tsx), and [template-library.tsx](../../../src/components/template-library.tsx), wrapped the `Daily activity` table in `overflow-x-auto` in [report-panel.tsx](../../../src/components/report-panel.tsx), added client validation with `noValidate` in `EntryCorrectionForm` in [history-panel.tsx](../../../src/components/history-panel.tsx), set the document title on [habits.$habitId.history.tsx](../../../src/routes/habits.$habitId.history.tsx), and applied `min-h-6` sizing to navigation and reload links across components and routes.

### Load and response measurements

`vp run verify:performance` started the production build (`node node_modules/srvx/bin/srvx.mjs --prod ... dist/server/server.js`) against an isolated PostgreSQL `17.10` database created via `TEST_DATABASE_URL`, with Drizzle migrations applied and `ANALYZE` run after seeding `12` users, `10` templates, `101` habits, `101` goal revisions, and `1,000,001` `activity_entry` rows (`10,000` entries per Habit across 10 benchmark Participants plus 1 cross-Participant entry, seeded in `7,692 ms`). After a 5 s warmup, 10 concurrent authenticated Participants ran mixed read and write loops with `50 ms` think time for `300 s`.

Cold first-use timings were measured before the warmup loop: server startup ready `455.72 ms`, anonymous `GET /` `349.3 ms`, `POST /api/auth/sign-in/email` `64.06 ms`, authenticated `GET /` `23.34 ms`, first `getTrackingWorkspace` `7.18 ms`, first `getHistory` `13.85 ms`, first 30-day `getReport` `7.98 ms`, and first `createEntry` `6.58 ms`.

Over the 300 s warm window, the 10 concurrent users completed `52,141` requests with `0` unexpected errors. Aggregate warm reads (`36,139` requests) measured `min 0.94 ms`, `p50 7.1 ms`, `p95 15.16 ms`, `p99 20.37 ms`, and `max 43.39 ms` (`<= 1,000 ms` NFR target passed). Aggregate warm writes (`16,002` requests) measured `min 2.38 ms`, `p50 6.2 ms`, `p95 12.18 ms`, `p99 16.02 ms`, and `max 29.71 ms` (`<= 1,000 ms` NFR target passed).

| Operation | Kind | Count | Min (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
| --- | --- | --: | --: | --: | --: | --: | --: |
| `listTemplates` | Read | 5,161 | 0.94 | 2.20 | 6.96 | 11.76 | 28.35 |
| `listHabits` | Read | 5,164 | 2.47 | 5.59 | 10.99 | 14.15 | 43.26 |
| `getToday` | Read | 5,164 | 2.71 | 5.98 | 12.25 | 15.97 | 43.39 |
| `getTrackingWorkspace` | Read | 5,166 | 3.25 | 7.10 | 14.07 | 19.58 | 34.26 |
| `getHistory` | Read | 5,161 | 7.21 | 12.12 | 20.39 | 25.22 | 36.15 |
| `getReport_7d` | Read | 5,161 | 4.75 | 8.22 | 14.34 | 18.26 | 28.35 |
| `getReport_30d` | Read | 5,162 | 4.73 | 7.99 | 13.41 | 16.88 | 23.50 |
| `createEntry` | Write | 5,165 | 2.71 | 5.94 | 11.81 | 15.43 | 27.91 |
| `updateEntry` | Write | 5,164 | 2.92 | 6.80 | 13.29 | 17.28 | 29.71 |
| `deleteEntry` | Write | 5,163 | 2.70 | 6.09 | 11.61 | 15.35 | 28.15 |
| `setReminder` | Write | 510 | 2.38 | 3.96 | 9.88 | 13.29 | 17.15 |

## Verification ledger

| Requirement ID | Feature/AC/STS | Actual test file/name or measurement | Execution status | Commit | Evidence | Tester | Date |
| --- | --- | --- | --- | --- | --- | --- | --- |
| FR-12, NFR-01 to NFR-08 | AC-F12-1 / STS-F12-1 | `vp check`, `vp run typecheck`, `vp exec drizzle-kit check`, deploy contract + `test_smoke.py` (10 tests), `vp test --run` (17 files, 146 tests), `vp run test:e2e` (13 tests), `vp run test:image` (1 test), `vp run verify:performance` (53 prod access checks, 52,141 requests, read p95 `15.16 ms`, write p95 `12.18 ms`, 0 errors) | PASS (local automated release, live Cloud Run #22 and live screen-reader UAT pending) | `f9cb84b` | [access-matrix.integration.test.ts](../../../tests/access-matrix.integration.test.ts), [accessibility-responsive.spec.ts](../../../e2e/accessibility-responsive.spec.ts), [verify-performance.ts](../../../scripts/verify-performance.ts), [performance-metrics.ts](../../../scripts/performance-metrics.ts) | Owner A | 2026-12-10 |
| NFR-06 | AC-F12-2 / STS-F12-2 | Isolated backup restoration drill ([#19](https://github.com/thrxpt/habitarc/issues/19)) | PENDING | None | None | None | None |
| FR-12 | AC-F12-3 / STS-F12-3 | Independent partner UAT execution and re-test | PENDING | None | None | None | None |
| FR-12 | AC-F12-4 / STS-F12-4 | Final DoD review, Cloud Run release, and grading artifacts ([#22](https://github.com/thrxpt/habitarc/issues/22)) | PENDING | None | None | None | None |
