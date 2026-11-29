# F11 — Progress summaries

Participants open progress reports from **Your Habits** or **History**. Each report covers one Habit and shows Lifetime Streaks separately from the selected period.

F11 passed local verification on November 29, 2026. Sprint 3 integration and independent acceptance remain pending.

Sprint 3. FR-11, BR-09–10/13–14/16–17, NFR-03–05. Depends on F06–F09. Owner B; A reviews.

Read the [SRS](../../srs.md), [System-Level SDS](../../system-sds.md), [feature inventory](../../features.md), [traceability matrix](../../traceability.md), [sprint plan](../plan.md), and [shared verification and Definition of Done](../README.md).

## Acceptance criteria and Software Test Specification

| AC / planned STS | Level | Setup and action | Required outcome |
| --- | --- | --- | --- |
| AC-F11-1 / STS-F11-1 | Unit + integration + E2E | In a completed seven-date window, five scheduled dates contain three completions and two misses; add off-schedule activity and today's entry | Completion Rate is 3/5 = 60%; activity totals include eligible off-schedule amounts; today is separate; period labels are unambiguous |
| AC-F11-2 / STS-F11-2 | Unit | Choose 30 dates, a newly created Habit, an archived Habit, zero scheduled dates, and historical goal changes | Only active-period dates/appropriate revisions count; empty denominator shows “Not scheduled”; no combined unrelated activity total |
| AC-F11-3 / STS-F11-3 | Integration + E2E | Correct an eligible past entry, refresh report, navigate by keyboard and screen-reader-friendly text | Figures update from the same source rules as history; charts have usable textual equivalents and labels |

## Local verification

On implementation commit `f23deb1`, `vp test --run --passWithNoTests=false` passed 140 tests with PostgreSQL 17. `vp run test:e2e` passed all 12 Chromium tests. Formatting, lint, type checking, migration checks, and the production build also passed.

| Requirement | Feature, AC, and STS | Behavior exercised | Status | Commit | Evidence | Tester | Date |
| --- | --- | --- | --- | --- | --- | --- | --- |
| FR-11, BR-09, BR-16 | F11, AC-F11-1, STS-F11-1 | Three of five scheduled dates yield 60%. Off-schedule amounts count toward the total. The window ends yesterday. | PASS | `f23deb1` | [Unit test](../../../tests/reports.unit.test.ts), [PostgreSQL integration](../../../tests/entries.integration.test.ts), [Chromium](../../../e2e/activity-entries.spec.ts) | Codex | 2026-11-29 |
| FR-11, BR-10, BR-11, BR-17 | F11, AC-F11-2, STS-F11-2 | The seven- and thirty-date windows respect start dates, archives, and Goal Revisions. Empty periods show “Not scheduled.” | PASS | `f23deb1` | [Unit tests](../../../tests/reports.unit.test.ts), [Chromium](../../../e2e/activity-entries.spec.ts) | Codex | 2026-11-29 |
| FR-11, NFR-01, NFR-03 | F11, AC-F11-3, STS-F11-3 | History corrections update reports. Keyboard filters distinguish Habits and periods. Table text exposes daily amounts and completion. Report requests enforce sign-in and the Participant role even when no Habit is selected. | PASS | `f23deb1` | [PostgreSQL integration](../../../tests/entries.integration.test.ts), [Habit filter](../../../tests/workspace-report.test.tsx), [Chromium](../../../e2e/activity-entries.spec.ts) | Codex | 2026-11-29 |

The November 25 progress checkpoint remains unverified.
