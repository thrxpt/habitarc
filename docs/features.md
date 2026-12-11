# Habitarc feature inventory

Status: F01–F11 are implemented, reviewed, and released on `main` through `v0.2.0-rc.1` (`e825bbc`, PR #54) with Sprint 3 quality and recovery hardening merged on `sprint-3` (`8e7d4c7`, PRs #55 and #56) and prepared for `release/v1.0.0`. F12 remains in progress for final independent UAT (`AC-F12-3`), live Cloud SQL/Cloud Run checks, and final assessed handoff (`AC-F12-4`, [#22](https://github.com/thrxpt/habitarc/issues/22)). See [Deliverable 2 PDF](../output/pdf/project-deliverable-2.pdf) (archived in PR #57, `9253b69`) and the [F12 verification ledger](sprints/sprint-3/f12-final-quality-and-assessed-handoff.md#verification-ledger) for actual execution results and open release gates.

Read the [SRS](srs.md) for requirement definitions, [traceability](traceability.md) for complete FR/BR/NFR coverage, [System-Level SDS](system-sds.md) for system responsibilities, and [three-sprint plan](sprints/plan.md) for goals and release gates.

## Features

| ID | Feature and contract/STS | Related requirements | Dependencies | Sprint | Implementation tickets | Status |
| --- | --- | --- | --- | --- | --- | --- |
| F01 | [Accounts and authorization](sprints/sprint-1/f01-accounts-and-authorization.md) | FR-01–02, BR-01/07, NFR-01/07 | None | 1 | [#4](https://github.com/thrxpt/habitarc/issues/4) | Released on `main` (#32, #54); Sprint 1 UAT PASS (`8aa8dab`); sign-out hydration fix in #55 |
| F02 | [Template creation and selection](sprints/sprint-1/f02-template-creation-and-selection.md) | FR-03, BR-02/12, NFR-01 | F01 | 1 | [#5](https://github.com/thrxpt/habitarc/issues/5) | Released on `main` (#32, #50, #51, #54); Sprint 1 UAT & #44/#45 retests PASS |
| F03 | [Habit setup](sprints/sprint-1/f03-habit-setup.md) | FR-04, BR-01–05/07–08/11–12 | F01, F02 | 1 | [#6](https://github.com/thrxpt/habitarc/issues/6) | Released on `main` (#32, #50, #51, #54); Sprint 1 UAT & #44/#45 retests PASS |
| F04 | [Activity recording and Today](sprints/sprint-1/f04-activity-recording-and-today.md) | FR-05, BR-01/03–09/13, NFR-02/04 | F03 | 1 | [#7](https://github.com/thrxpt/habitarc/issues/7) | Released on `main` (#32, #54); Sprint 1 UAT PASS (`8aa8dab`) |
| F05 | [Reproducible persistence and delivery](sprints/sprint-1/f05-reproducible-persistence-and-delivery.md) | FR-12, NFR-06–08 | Infrastructure starts alongside F01; release needs F01–F04 | 1 | [#8](https://github.com/thrxpt/habitarc/issues/8), [#9](https://github.com/thrxpt/habitarc/issues/9) | Released on `main` (#40–#43, #54); deployed to Cloud Run (`sd31d6c61-00012-dex`); live Cloud SQL restore blocked pending TA/Portal (#19/#22) |
| F06 | [History and corrections](sprints/sprint-2/f06-history-and-corrections.md) | FR-06, BR-01/03–09/13, NFR-02 | F04 | 2 | [#10](https://github.com/thrxpt/habitarc/issues/10) | Released on `main` (#34, #52, #54); validation/a11y polish in #55; final UAT pending #22 |
| F07 | [Goal and schedule revisions](sprints/sprint-2/f07-goal-and-schedule-revisions.md) | FR-07, BR-03–05/10/13 | F03, F06 | 2 | [#11](https://github.com/thrxpt/habitarc/issues/11) | Released on `main` (#35, #52, #54); final UAT pending #22 |
| F08 | [Template and Habit lifecycle](sprints/sprint-2/f08-template-and-habit-lifecycle.md) | FR-08, BR-08/11–12 | F02, F03, F07 | 2 | [#12](https://github.com/thrxpt/habitarc/issues/12), [#13](https://github.com/thrxpt/habitarc/issues/13) | Released on `main` (#36, #37, #52, #54); final UAT pending #22 |
| F09 | [Streaks](sprints/sprint-2/f09-streaks.md) | FR-09, BR-05/09–11/14 | F06–F08 | 2 | [#14](https://github.com/thrxpt/habitarc/issues/14) | Released on `main` (#38, #52, #54); final UAT pending #22 |
| F10 | [In-app Reminders](sprints/sprint-2/f10-in-app-reminders.md) | FR-10, BR-05/07/11/15 | F04, F07, F08 | 2 | [#15](https://github.com/thrxpt/habitarc/issues/15) | Released on `main` (#39, #52, #54); final UAT pending #22 |
| F11 | [Progress summaries](sprints/sprint-3/f11-progress-summaries.md) | FR-11, BR-09–10/13–14/16–17, NFR-03–05 | F06–F09 | 3 | [#17](https://github.com/thrxpt/habitarc/issues/17) | Released on `main` (#53, #54); table overflow/a11y polish in #55; final UAT pending #22 |
| F12 | [Final quality and assessed handoff](sprints/sprint-3/f12-final-quality-and-assessed-handoff.md) | FR-12, NFR-01–08 | All required features, independent UAT, and approved maintenance | 3 | [#16](https://github.com/thrxpt/habitarc/issues/16), [#18](https://github.com/thrxpt/habitarc/issues/18), [#19](https://github.com/thrxpt/habitarc/issues/19), [#21](https://github.com/thrxpt/habitarc/issues/21), [#22](https://github.com/thrxpt/habitarc/issues/22) | In progress: #16, #18 (#55), #19 (#56), #21 (#57) closed; live GCP checks, final UAT (`AC-F12-3`), and final release/PDF/video (`AC-F12-4`, #22) open |

Feature dependencies summarize the accepted contracts. The approved 19 vertical tickets are native sub-issues of [specification #3](https://github.com/thrxpt/habitarc/issues/3); their native blocking edges govern the finer-grained execution frontier. In particular, template maintenance and Habit archiving are separate slices, and deployment can begin before the entire tracking journey is ready.

Cross-cutting security, accessibility, responsive behavior, concurrency, and evidence obligations apply as each relevant operation/screen is introduced. F12 measures the final integrated product; it does not defer those responsibilities until Sprint 3. The [traceability matrix](traceability.md) names establishment and verification sprints for these requirements.

## Separate maintenance obligation

[M01 / ticket #20](https://github.com/thrxpt/habitarc/issues/20) is closed as completed via [#45](https://github.com/thrxpt/habitarc/issues/45) / PR #51 (`50372b1`, deployed on `sd31d6c61-00010-jik`, independent BunnyFit retest PASS `EV-RT45-1`–`EV-RT45-6`). Per the Lab 7 course announcement recorded in [Deliverable 2 PDF](../output/pdf/project-deliverable-2.pdf) (p. 2), external instructor/TA pre-approval was removed while retaining change-request, pre-code contract review, regression, review, and deployment evidence.

## Change and completion tracking

Keep IDs stable. Record approved scope or sprint changes with affected requirements, contracts, tests, and releases. Actual evidence belongs in the verification ledger described by the [shared Definition of Done](sprints/README.md#definition-of-done-and-evidence-protocol); disclose incomplete, failed, and skipped work.
