# F12 — Final quality and assessed handoff

Local AC-F12-1 verification passed at commit `0e89da3c5f780d1422b18996362af1ea6ddae390` (`0e89da3`) on branch `test/integrated-quality-verification`. Live Cloud Run checks, AC-F12-2 ([#19](https://github.com/thrxpt/habitarc/issues/19)), independent partner UAT (AC-F12-3), and AC-F12-4 ([#22](https://github.com/thrxpt/habitarc/issues/22)) remain pending.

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

Issue [#18](https://github.com/thrxpt/habitarc/issues/18) ran on commit `0e89da3c5f780d1422b18996362af1ea6ddae390` (`0e89da3`) on `2026-12-10`. The test environment ran PostgreSQL `17.10` (`postgres:17-alpine`), Node.js `v26.13.1`, Bun `1.4.4`, Vite+ `v1.6.0` (Vitest `v5.1.0`, Oxfmt `v0.78.0`, Oxlint `v1.93.0`), Playwright Chromium (`1.65.1`), and `@axe-core/playwright` (`^4.14.1`).

### Suite runs on the tested commit

A grep scan across `tests/`, `e2e/`, `release-tests/`, and `deploy/tests/` for `.skip`, `.only`, `.todo`, `.fixme`, `xit(`, `xtest(`, `describe.skip`, and `test.skip` returned `0` matches.

| Check | Command | Result | Details |
| --- | --- | --- | --- |
| Format and lint | `vp check` | PASS | 159 files formatted, 0 errors or warnings across 93 files |
| TypeScript | `vp run typecheck` | PASS | `tsc --noEmit` exited 0 |
| Database schema | `vp exec drizzle-kit check` | PASS | Migrations match `src/server/schema.ts` |
| Deploy scripts and smoke suite | `bash -n deploy/deploy.sh deploy/release.sh && bash deploy/tests/test-release.sh && python3 -m unittest discover -s deploy/tests -p 'test_smoke.py'` | PASS | Portal checks passed and 10 Python unit tests ran in 0.534 s (mock unauthenticated path logs `SKIP login: optional smoke credentials not configured`) |
| Unit, UI, and integration tests | `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp test --run --passWithNoTests=false` | PASS | 17 files, 145 tests passed, 0 failed, 0 skipped in 11.47 s |
| End-to-end and accessibility suite | `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp run test:e2e` | PASS | 13 tests passed across 1 worker in 36.5 s against `vp dev` (`e2e/server.ts`) |
| Production build and Docker boot | `vp run build && docker build --build-arg REVISION="$(git rev-parse HEAD)" --tag habitarc:verify . && vp run test:image` | PASS | Client built in 317 ms, server built in 175 ms, and `release-tests/image.test.ts` passed (1 file, 1 test in 6.64 s) |
| Production access and load run | `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/habitarc_auth_test vp run verify:performance` | PASS | 43 access checks passed, 52,383 warm requests in 300 s, 0 unexpected errors, read p95 16.69 ms, write p95 11.57 ms |

The 17 Vitest suites covered `tests/access-matrix.integration.test.ts` (1), `tests/account-date-refresh.test.tsx` (1), `tests/account-screen.test.tsx` (7), `tests/auth.integration.test.ts` (18), `tests/entries.integration.test.ts` (23), `tests/entries.unit.test.ts` (9), `tests/habits.integration.test.ts` (30), `tests/operator-error.unit.test.ts` (3), `tests/performance-metrics.unit.test.ts` (4), `tests/reports.unit.test.ts` (3), `tests/templates.integration.test.ts` (5), `tests/templates.unit.test.ts` (4), `tests/tracking.unit.test.ts` (5), `tests/workspace-habits.test.tsx` (18), `tests/workspace-report.test.tsx` (1), `tests/workspace-templates.test.tsx` (7), and `tests/workspace-today.test.tsx` (6).

### Access and session matrix

The HTTP matrix in `tests/access-matrix.integration.test.ts` tested all 18 exported server functions in `src/server/functions.ts` (`getIdentity`, `getWorkspace`, `listTemplates`, `createTemplate`, `updateTemplate`, `archiveTemplate`, `listHabits`, `createHabit`, `reviseGoal`, `archiveHabit`, `setReminder`, `getToday`, `getTrackingWorkspace`, `getHistory`, `getReport`, `createEntry`, `updateEntry`, and `deleteEntry`), the SSR routes (`/`, `/habits/$habitId/history`, and `/reports`), and `/api/auth/*` against an isolated PostgreSQL database and live `vp dev` server.

Those checks verified anonymous calls, wrong-role calls, cross-Participant `habitId` and `entryId` requests, spoofed `participantId` payloads, missing or foreign `origin` headers, `sec-fetch-site: cross-site`, `GET`-to-`POST` method mismatches, revoked sessions for both roles, disabled Better Auth paths (`/api/auth/sign-up/email`, `/api/auth/forget-password`, `/api/auth/request-password-reset`, `/api/auth/change-password`, `/api/auth/update-user`, and `/api/auth/delete-user`), security headers (`cache-control: no-store` and `x-content-type-options: nosniff`), untouched database rows after unauthorized mutations, and HTTP `429` throttling after 10 bad sign-in attempts.

Inside `scripts/verify-performance.ts`, `verifyProductionAccessMatrix` executed 43 HTTP checks against the compiled `NODE_ENV=production` `dist/server/server.js` server using its production Seroval `_serverFn` IDs, covering all 18 server functions anonymously and across roles or Participants, SSR responses (`401`, `401`, `403`, and `404`), disabled sign-up (`404`), and revoked sign-out (`401`). All 43 checks passed. Live Cloud Run IAP and HTTPS ingress checks wait on deployment review ([#22](https://github.com/thrxpt/habitarc/issues/22)).

### Accessibility and layout checks

`e2e/accessibility-responsive.spec.ts` exercised anonymous, Program Manager, and Participant flows by keyboard in Chromium across `1280x800`, `360x800`, 200% browser zoom (`640x400` CSS viewport at `deviceScaleFactor: 2`), and 200% root text resize (`html { font-size: 200% !important; }` at `1280x800`). Because `playwright.config.ts` targets `e2e/server.ts`, browser E2E runs against `vp dev`, while `vp run build`, `scripts/verify-performance.ts`, and `release-tests/image.test.ts` check the compiled production bundle and container image.

On every screen and form state, `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) reported `0` critical or serious violations, `0` unnamed `<fieldset>` elements, and `scrollWidth <= clientWidth` across the document. Interactive checks verified visible `:focus-visible` outlines (`>= 2 px`), `aria-invalid` and `aria-describedby` error links, focus restoration to `Cancel` on destructive confirmations, accessible `Daily activity` table columns and `<progress>` `aria-valuetext` strings textually matching numeric counts up to `1,000,000 counts`, and working `<select>` keyboard filtering on `/reports`.

Fixes landed across components and routes during `#18`:

- Replaced `<fieldset>` with `<div data-slot="field">` for single labeled inputs in [src/components/ui/field.tsx](../../../src/components/ui/field.tsx) while keeping `FieldSet` and `<legend>` for control groups, and updated [tests/account-screen.test.tsx](../../../tests/account-screen.test.tsx).
- Deepened `--ring` from `#648b72` to `#3d6b52` with a `3 px` focus offset in [src/styles.css](../../../src/styles.css) and applied `focus-visible:outline-3` across [button.tsx](../../../src/components/ui/button.tsx), [input.tsx](../../../src/components/ui/input.tsx), [checkbox.tsx](../../../src/components/ui/checkbox.tsx), [template-form.tsx](../../../src/components/template-form.tsx), [template-library.tsx](../../../src/components/template-library.tsx), and [report-panel.tsx](../../../src/components/report-panel.tsx).
- Changed `transition-all` to `transition-colors` on `Button` in [src/components/ui/button.tsx](../../../src/components/ui/button.tsx) to eliminate a transient `3.75:1` contrast violation after form submission, switched fixed control heights to `h-auto min-h-*`, and enabled wrapped button text.
- Added the `"Skip to main content"` link and wrapped header in [account-shell.tsx](../../../src/components/account-shell.tsx), added `wrap-anywhere` on headings in [page-heading.tsx](../../../src/components/page-heading.tsx), [today-panel.tsx](../../../src/components/today-panel.tsx), [habit-list.tsx](../../../src/components/habit-list.tsx), and [template-library.tsx](../../../src/components/template-library.tsx), wrapped the `Daily activity` table in `overflow-x-auto` in [report-panel.tsx](../../../src/components/report-panel.tsx), added client validation with `noValidate` in `EntryCorrectionForm` in [history-panel.tsx](../../../src/components/history-panel.tsx), set the document title on [habits.$habitId.history.tsx](../../../src/routes/habits.$habitId.history.tsx), and applied `min-h-6` sizing to navigation and reload links across components and routes.

### Load and response measurements

`vp run verify:performance` started the production build (`node node_modules/srvx/bin/srvx.mjs --prod ... dist/server/server.js`) against an isolated PostgreSQL `17.10` database seeded with `12` users, `10` templates, `101` habits, `101` goal revisions, and `1,000,001` `activity_entry` rows (`10,000` entries per Habit across 10 benchmark Participants plus 1 cross-Participant entry, seeded and analyzed in `9,390 ms`). After a 5 s warmup, 10 concurrent authenticated Participants ran mixed read and write loops with `50 ms` think time for `300 s`.

Cold first-use timings were measured before the warmup loop: server startup ready `523.35 ms`, anonymous `GET /` `416.87 ms`, `POST /api/auth/sign-in/email` `68.4 ms`, authenticated `GET /` `23.87 ms`, first `getTrackingWorkspace` `7.97 ms`, first `getHistory` `15.69 ms`, first 30-day `getReport` `7.96 ms`, and first `createEntry` `6.54 ms`.

Over the 300 s warm window, the 10 concurrent users completed `52,383` requests with `0` unexpected errors. Aggregate warm reads (`36,309` requests) measured `min 0.87 ms`, `p50 6.78 ms`, `p95 16.69 ms`, `p99 24.01 ms`, and `max 98.66 ms` (`<= 1,000 ms` NFR target passed). Aggregate warm writes (`16,074` requests) measured `min 2.56 ms`, `p50 5.6 ms`, `p95 11.57 ms`, `p99 16.52 ms`, and `max 95.08 ms` (`<= 1,000 ms` NFR target passed).

| Operation | Kind | Count | Min (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
| --- | --- | --: | --: | --: | --: | --: | --: |
| `listTemplates` | Read | 5,187 | 0.87 | 2.29 | 7.64 | 13.86 | 25.41 |
| `listHabits` | Read | 5,186 | 2.47 | 5.12 | 10.59 | 15.32 | 33.77 |
| `getToday` | Read | 5,185 | 2.60 | 5.46 | 10.99 | 15.66 | 43.59 |
| `getTrackingWorkspace` | Read | 5,184 | 3.19 | 6.25 | 11.72 | 16.06 | 42.96 |
| `getHistory` | Read | 5,188 | 7.26 | 13.03 | 24.00 | 33.37 | 79.44 |
| `getReport_7d` | Read | 5,189 | 4.73 | 8.81 | 16.76 | 24.08 | 98.66 |
| `getReport_30d` | Read | 5,190 | 4.71 | 8.02 | 14.49 | 21.39 | 86.23 |
| `createEntry` | Write | 5,193 | 2.59 | 5.87 | 12.07 | 17.86 | 95.08 |
| `updateEntry` | Write | 5,187 | 2.85 | 5.71 | 11.70 | 16.33 | 44.47 |
| `deleteEntry` | Write | 5,184 | 2.56 | 5.41 | 11.10 | 15.57 | 51.07 |
| `setReminder` | Write | 510 | 2.61 | 3.89 | 7.83 | 12.06 | 14.80 |

## Verification ledger

| Requirement ID | Feature/AC/STS | Actual test file/name or measurement | Execution status | Commit | Evidence | Tester | Date |
| --- | --- | --- | --- | --- | --- | --- | --- |
| FR-12, NFR-01 to NFR-08 | AC-F12-1 / STS-F12-1 | `vp check`, `vp run typecheck`, `vp exec drizzle-kit check`, deploy contract + `test_smoke.py` (10 tests), `vp test --run` (17 files, 145 tests), `vp run test:e2e` (13 tests), `vp run test:image` (1 test), `vp run verify:performance` (43 prod access checks, 52,383 requests, read p95 `16.69 ms`, write p95 `11.57 ms`, 0 errors) | PASS (local release, live Cloud Run pending #22) | `0e89da3` | [access-matrix.integration.test.ts](../../../tests/access-matrix.integration.test.ts), [accessibility-responsive.spec.ts](../../../e2e/accessibility-responsive.spec.ts), [verify-performance.ts](../../../scripts/verify-performance.ts), [performance-metrics.ts](../../../scripts/performance-metrics.ts) | Owner A | 2026-12-10 |
| NFR-06 | AC-F12-2 / STS-F12-2 | Isolated backup restoration drill ([#19](https://github.com/thrxpt/habitarc/issues/19)) | PENDING | None | None | None | None |
| FR-12 | AC-F12-3 / STS-F12-3 | Independent partner UAT execution and re-test | PENDING | None | None | None | None |
| FR-12 | AC-F12-4 / STS-F12-4 | Final DoD review, Cloud Run release, and grading artifacts ([#22](https://github.com/thrxpt/habitarc/issues/22)) | PENDING | None | None | None | None |
