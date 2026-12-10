# Deploy Habitarc through Student Cloud Portal

The Lab 5 release uses the resources the TA assigned to team `sd31d6c61` in `cpe-se-course-2026`, region `asia-southeast1`. The Portal manages Cloud Run, Cloud SQL, Artifact Registry and IAM. The team configures app secrets in its existing Secret Manager slots. The deadline is November 22, 2026. See [F05](sprints/sprint-1/f05-reproducible-persistence-and-delivery.md) and [issue #8](https://github.com/thrxpt/habitarc/issues/8) for acceptance criteria.

## Portal and GitHub setup

1. Open **Team resources** in the Portal and confirm service `sd31d6c61`, job `sd31d6c61-migrate`, registry `sd31d6c61` and SQL instance `sd31d6c61-pg`. Use the Gmail registered in the Portal for CLI access. Confirm backup configuration, quota and access through grading with the TA.
2. Create the GitHub environment **`demo`** with `main` as the deployment branch. Add a teammate as a required reviewer, enable **Prevent self-review** and disable administrator bypass. Copy `GCP_PROJECT_ID`, `GCP_REGION`, `WIF_PROVIDER` and `WIF_SERVICE_ACCOUNT` from the Portal into its **Environment variables**.
3. Add a generated Better Auth secret to Portal slot `sd31d6c61-app-secret-1`. Set `HABITARC_AUTH_SECRET_VERSION` in GitHub to the enabled version number. Keep that version stable across releases to preserve existing sessions.
4. For first-run account setup, prepare a private JSON file outside the repository with two Participants and one Program Manager. Add its contents to Portal slot `sd31d6c61-app-secret-2` and set `HABITARC_ACCOUNTS_SECRET_VERSION` in GitHub to that version number. See the [account input contract](auth.md#provision-synthetic-accounts-privately).

Optional CLI commands for the TA's downloaded `project-kit` under `.local/project-kit`:

```sh
openssl rand -hex 32 | bash .local/project-kit/kit.sh --env-file deploy/project-kit/resources.env secrets add 1 --from-stdin
bash .local/project-kit/kit.sh --env-file deploy/project-kit/resources.env secrets add 2 --from-file /private/path/habitarc-accounts.json
```

Use only references and version numbers in GitHub. The existing `DATABASE_URL` binding and Cloud SQL Unix socket stay on both Portal resources. The image uses `pg`, which accepts the Portal's PostgreSQL URL. Drizzle needs permission to use `btree_gist`. If the job reports a permission error, give the TA the job name and the redacted error.

## Preview and release

```sh
bash deploy/deploy.sh
bash deploy/tests/test-release.sh
python3 -m unittest discover -s deploy/tests -p 'test_smoke.py'
```

The preview prints the release commands with placeholder image and revision values. `Validate` runs the release-script and smoke-test checks, regular suites and the production image test. The image test covers migration, private account setup, login, identity, logout and session persistence across app container replacement against disposable PostgreSQL.

After review and integration into `main`, open **Actions → Deploy demo → Run workflow** and have the `demo` reviewer approve. Select `provision_accounts` on the first release to create the synthetic accounts. Provisioning skips existing accounts and preserves their passwords. Optionally set `SMOKE_EMAIL` (environment variable) and `SMOKE_PASSWORD` (environment secret) to a non-privileged synthetic Participant account in `demo` to include a live sign-in/sign-out verification after promotion or rollback.

Dispatching from any branch other than `main` fails before testing or authenticating to GCP. GitHub enforces the `demo` environment policy and pauses the deploy job for the independent reviewer before the job starts or requests an OIDC credential.

1. Lab 5's `test-and-docker` invokes `Validate` and uploads the tested image archive for the same commit.
2. The deploy job authenticates through Portal OIDC, publishes the tested image and resolves its registry digest.
3. `deploy/release.sh` updates the assigned migration job to run `node dist/operators/migrate.mjs` using that digest, with one task and zero retries. Optional provisioning runs `node dist/operators/provision.mjs --file /secrets/habitarc-provision/accounts.json` against the mounted secret file in that job. When provisioning finishes or fails, the release restores the migration command and removes `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, and the mounted accounts file from the job. A routine release removes those settings before running migrations. The migration job and any cleanup must succeed before the service update. If a runner interruption or cleanup failure leaves the settings attached, rerun the workflow with `provision_accounts` off to clear them.
4. The assigned service listens on port 8080 using the image's default command. It derives `BETTER_AUTH_URL` from the existing service URL. It uses up to one instance per revision with five PostgreSQL connections per app process. It stages a candidate and runs `deploy/smoke_test.py` (public read-only checks for the Habitarc sign-in page and anonymous session response) before promoting that revision, then `.github/workflows/deploy.yml` runs `python3 deploy/smoke_test.py "$SERVICE_URL"` against the live service URL after promotion or rollback.

### Cloud SQL connection headroom

Budget up to **10 connections** for the current and candidate revisions together (one instance per revision, five connections per instance). Reserve **5 more** for the single migration or provisioning task, even though the job finishes before the candidate starts. Plan for **15 connections for Habitarc**, plus room for TA and operator connections and any brief Cloud Run scaling above the configured limit. Confirm available capacity with the TA before the first release. These figures are planning estimates for the Portal database.

Keep the commit, workflow URL, image digest, revision and live URL from the summary. Verify login, identity, logout and retrieval of the same saved Activity Entries and account data after a revision change using the synthetic accounts. Record the TA's backup and retention configuration. The earlier [required-check failure](https://github.com/thrxpt/habitarc/actions/runs/43592070147) and [production image CI run](https://github.com/thrxpt/habitarc/actions/runs/43735877612) remain available as prior evidence. Live Portal release and persistence verification are pending.

To roll back, identify a ready revision of this service that was released successfully and works with the current database schema. Run **Deploy demo** with `rollback_revision` set to that revision. Rollback switches traffic and leaves the database schema in place. Work with the TA for infrastructure changes, backup recovery or cleanup.

## Backup retention, Portal/cost review, and isolated recovery procedure

### Cloud SQL configuration and retention (`sd31d6c61-pg`)

Read-only inspection of `cpe-se-course-2026:asia-southeast1:sd31d6c61-pg` confirms ordinary single-zone PostgreSQL configured by the Student Cloud Portal (`managed-by=cpe334-portal`):

- **Instance**: `POSTGRES_16` (`POSTGRES_16_15`), edition `ENTERPRISE`, tier `db-f1-micro`, availability `ZONAL` in `asia-southeast1-c`, `10` GB `PD_SSD` (`storageAutoResize: false`), `deletionProtectionEnabled: false`, `pricingPlan: PER_USE`.
- **Automated backup policy**: `backupTier: STANDARD`, daily backup window starting `03:00` UTC, `retainedBackups: 7` (`COUNT`), `transactionLogRetentionDays: 7`.
- **Observed backup history**: 13 completed daily `BACKUP_VOLUME` operations ran between `2026-11-22T05:34:54.675Z` and `2026-12-04T04:41:11.795Z` (`abcda48c-933d-4ac9-981d-73e600000031`, `backupId: 1796353200000`, completed `2026-12-04T04:43:26.815Z` in `135.02 s`).

### Portal continuity and cost review

Per [ADR 0002](adr/0002-cloud-run-and-cloud-sql.md), the Student Cloud Portal superseded the personal `$300` GCP trial project for course hosting on November 22, 2026 (`cpe-se-course-2026` rather than student trial billing, so personal trial credit deduction is `0` under the Portal setup). The assigned Portal resources enforce bounded sizing: Cloud SQL `db-f1-micro`, single-zone `asia-southeast1-c`, `10` GB `PD_SSD` (`storageAutoResize: false`), `7` retained daily backups plus `7`-day transaction logs, and Cloud Run `min-instances: 0`, `max-instances: 1`, `512Mi`, `1 CPU`, with a `15`-connection budget (`10` across current/candidate revisions plus `5` for the migration job).

On `2026-12-10`, read-only audit output (`vp run verify:recovery --audit-gcloud`) observed three operational blockers on the Portal database:

1. `sd31d6c61-pg` is `STOPPED` (`activationPolicy: NEVER`) since `UPDATE` operation `c222e90c-314a-4095-a196-253b00000031` (`2026-12-05T10:12:38.187Z` by `cpe334test26@gmail.com`), leaving live `GET /api/auth/get-session` at HTTP `503`.
2. Because the instance has been off since December 5, the newest completed Cloud SQL backup is `155.03 h` old (`> 24 h` NFR-06 target).
3. Student IAM (`treeraphat234@gmail.com`) is permitted to run `gcloud sql instances describe` and `gcloud sql operations list`, while `gcloud sql backups list` and `gcloud sql databases list` return `HTTP 403`.

Before the final assessed release ([#22](https://github.com/thrxpt/habitarc/issues/22)), coordinate with the TA/Portal to start `sd31d6c61-pg` (`ALWAYS`), verify a fresh `<= 24 h` backup runs, confirm the instructor's grading access end date and `deletionProtectionEnabled` (`false`) continuity, and keep the Portal-assigned limits intact.

### Safe rollback and isolated recovery procedures

- **Application traffic rollback**: When a bad application revision does not introduce an incompatible schema change, use **Actions → Deploy demo** with `rollback_revision` set to a ready revision of `sd31d6c61`. Traffic shifts without touching `sd31d6c61-pg`.
- **Automated local isolated recovery drill** (does not touch GCP or development storage):
  ```sh
  vp run build
  vp run verify:recovery --audit-gcloud
  vp run verify:recovery --require-cloud-sql-ready
  ```
  `scripts/verify-backup-recovery.ts` starts isolated loopback `postgres:16-alpine` source and target containers, enforces `assertIsolatedRecoveryTarget` (blocking remote hosts, identical endpoints, and `sd31d6c61-pg` / `cpe-se-course-2026` / `35.240.253.74`), captures a timed `pg_dump --format=custom --no-owner --no-acl` archive, verifies a simulated truncated-archive restore failure and clean target reset/retry, performs a timed intact `pg_restore`, verifies all 7 Drizzle migrations, table row counts, and database triggers/constraints on the raw restored database before running `migrate()` to prove idempotency, boots the compiled production server against the restored database to verify accounts, templates, Habits, Goal Revisions, Reminders, Activity Entry IDs/amounts, Streaks, reports, `mutation_receipt` replay, and access boundaries, and confirms the source database row counts remain unchanged. Passing `--audit-gcloud` records the read-only Cloud SQL audit without failing the local drill when Cloud SQL is stopped or IAM-blocked; passing `--require-cloud-sql-ready` additionally runs the Cloud SQL audit and exits non-zero whenever `cloudSqlAudit.evaluated.status !== "READY"` (including unauthorized `gcloud sql backups list`).
- **TA/Portal-assisted live Cloud SQL isolated restore**:
  1. Never run a restore or clone operation targeting `sd31d6c61-pg`, and never point the assessed `sd31d6c61` Cloud Run service at recovery storage.
  2. Confirm `sd31d6c61-pg` is `RUNNABLE` and record the backup ID/timestamp (`<= 24 h` recovery-point age).
  3. Restore the selected backup into a separate isolated Cloud SQL instance (or authorized isolated PostgreSQL storage) with separate credentials and measure wall-clock time from restore start to verified application readiness (`<= 60 min` target).
  4. Verify `drizzle.__drizzle_migrations`, `btree_gist`, sample account login/identity, Activity Templates, Habits, Activity Entry IDs/amounts, and post-restore persistence against the isolated instance only.
  5. Record commands/steps, timings, and any failures/retries in F12 evidence, then delete the isolated recovery instance.
- **Schema applicability for final release**: All 7 Drizzle migrations (`0000_auth` through `0006_habit-reminder-time`) and `src/server/schema.ts` are unchanged between the deployed revision `sd31d6c61-00012-dex` (commit `e825bbcf7689df3512d0ff6cd74e98f711a72dd6`) and the `#19` drill commit (`cf57e63539f2ec645810ec6dc0aa474880550507`). Final-release verification in `#22` must confirm `drizzle/` matches this migration set or re-run the recovery drill after any migration change.

## Project Kit status and dry run

Use the TA's Project Kit for status and logs. The repo profile in `deploy/project-kit/` contains public resource identifiers and sample secret references. The Portal workflow is the release path used for Lab 5 evidence.

```sh
bash .local/project-kit/kit.sh --env-file deploy/project-kit/resources.env doctor
bash .local/project-kit/kit.sh \
  --env-file deploy/project-kit/resources.env \
  --app-env deploy/project-kit/app.env.example \
  --secrets-map deploy/project-kit/secrets.map.example \
  --dry-run deploy
```
