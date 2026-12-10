export const MAX_RECOVERY_POINT_AGE_HOURS = 24;
export const MAX_RESTORE_DURATION_MS = 60 * 60 * 1000;
export const ASSESSED_CLOUD_SQL_INSTANCE = "sd31d6c61-pg";
export const ASSESSED_CLOUD_SQL_PROJECT = "cpe-se-course-2026";
export const ASSESSED_CLOUD_SQL_PRIMARY_IP = "35.240.253.74";
export const ASSESSED_CLOUD_SQL_IDENTIFIERS = [
  ASSESSED_CLOUD_SQL_INSTANCE,
  ASSESSED_CLOUD_SQL_PROJECT,
  ASSESSED_CLOUD_SQL_PRIMARY_IP,
] as const;
export const LOOPBACK_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "::1",
  "[::1]",
]);

export interface RecoveryTimingInput {
  restoreDurationMs: number;
  recoveryPointAgeHours: number;
}

export interface RecoveryTimingReport {
  restoreDurationMs: number;
  recoveryPointAgeHours: number;
  maxRestoreDurationMs: number;
  maxRecoveryPointAgeHours: number;
  within60MinuteRto: boolean;
  within24HourRpo: boolean;
  passesTargets: boolean;
}

export interface IsolatedRecoveryTargetInput {
  sourceDatabaseUrl: string;
  targetDatabaseUrl: string;
  targetIdentifier?: string;
}

export interface CloudSqlInstanceSummary {
  name: string | null;
  project: string | null;
  region: string | null;
  zone: string | null;
  tier: string | null;
  edition: string | null;
  databaseVersion: string | null;
  databaseInstalledVersion: string | null;
  dataDiskSizeGb: string | null;
  dataDiskType: string | null;
  availabilityType: string | null;
  storageAutoResize: boolean | null;
  deletionProtectionEnabled: boolean | null;
  state: string | null;
  activationPolicy: string | null;
}

export interface CloudSqlBackupOperationSummary {
  name: string | null;
  backupId: string | null;
  startTime: string | null;
  endTime: string | null;
  durationSeconds: number | null;
}

export interface CloudSqlUpdateOperationSummary {
  name: string | null;
  startTime: string | null;
  endTime: string | null;
  user: string | null;
}

export interface CloudSqlBackupStateReport {
  status: "READY" | "BLOCKED";
  evaluatedAt: string;
  instance: CloudSqlInstanceSummary;
  backups: {
    enabled: boolean;
    backupTier: string | null;
    startTimeUtc: string | null;
    retainedBackups: number | null;
    transactionLogRetentionDays: number | null;
    completedCount: number;
    latestBackup: CloudSqlBackupOperationSummary | null;
    recoveryPointAgeHours: number | null;
    within24HourRpo: boolean;
    backupsListAuthorized: boolean | null;
  };
  latestUpdate: CloudSqlUpdateOperationSummary | null;
  blockers: string[];
}

export interface EvaluateCloudSqlBackupStateOptions {
  backupsListAuthorized?: boolean;
}

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_SECOND = 1000;

const asRecord = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entries = Object.entries(value);
  return Object.fromEntries(entries);
};

const readProp = (
  record: Record<string, unknown> | undefined,
  key: string
): unknown => (record === undefined ? undefined : record[key]);

const readStringProp = (
  record: Record<string, unknown> | undefined,
  key: string
): string | null => {
  const value = readProp(record, key);
  return typeof value === "string" ? value : null;
};

const readBooleanProp = (
  record: Record<string, unknown> | undefined,
  key: string
): boolean | null => {
  const value = readProp(record, key);
  return typeof value === "boolean" ? value : null;
};

const readNumberProp = (
  record: Record<string, unknown> | undefined,
  key: string
): number | null => {
  const value = readProp(record, key);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

const parseIsoMs = (value: string | null): number | null => {
  if (value === null) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const roundTwoDecimals = (value: number): number =>
  Math.round(value * 100) / 100;

/** Compute non-negative recovery-point age in hours rounded to two decimal places. */
export const computeRecoveryPointAgeHours = (
  backupTimestampIso: string | null,
  evaluatedAtIso: string
): number | null => {
  const backupMs = parseIsoMs(backupTimestampIso);
  const evaluatedAtMs = parseIsoMs(evaluatedAtIso);
  if (backupMs === null || evaluatedAtMs === null) {
    return null;
  }
  return roundTwoDecimals(
    Math.max(0, (evaluatedAtMs - backupMs) / MS_PER_HOUR)
  );
};

const pickLatestRecordByTimestamp = (
  records: readonly Record<string, unknown>[]
): Record<string, unknown> | undefined => {
  let latest: Record<string, unknown> | undefined;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const record of records) {
    const timestamp =
      parseIsoMs(readStringProp(record, "endTime")) ??
      parseIsoMs(readStringProp(record, "startTime"));
    const score = timestamp ?? Number.NEGATIVE_INFINITY;
    if (latest === undefined || score > latestMs) {
      latest = record;
      latestMs = score;
    }
  }
  return latest;
};

const summarizeCloudSqlInstance = (
  instanceRecord: Record<string, unknown>,
  settings: Record<string, unknown> | undefined
): CloudSqlInstanceSummary => ({
  name: readStringProp(instanceRecord, "name"),
  project: readStringProp(instanceRecord, "project"),
  region: readStringProp(instanceRecord, "region"),
  zone: readStringProp(instanceRecord, "gceZone"),
  tier: readStringProp(settings, "tier"),
  edition: readStringProp(settings, "edition"),
  databaseVersion: readStringProp(instanceRecord, "databaseVersion"),
  databaseInstalledVersion: readStringProp(
    instanceRecord,
    "databaseInstalledVersion"
  ),
  dataDiskSizeGb: readStringProp(settings, "dataDiskSizeGb"),
  dataDiskType: readStringProp(settings, "dataDiskType"),
  availabilityType: readStringProp(settings, "availabilityType"),
  storageAutoResize: readBooleanProp(settings, "storageAutoResize"),
  deletionProtectionEnabled: readBooleanProp(
    settings,
    "deletionProtectionEnabled"
  ),
  state: readStringProp(instanceRecord, "state"),
  activationPolicy: readStringProp(settings, "activationPolicy"),
});

const summarizeLatestBackup = (
  latestBackupRecord: Record<string, unknown> | undefined,
  evaluatedAtIso: string
): {
  latestBackup: CloudSqlBackupOperationSummary | null;
  recoveryPointAgeHours: number | null;
} => {
  if (latestBackupRecord === undefined) {
    return { latestBackup: null, recoveryPointAgeHours: null };
  }
  const startTime = readStringProp(latestBackupRecord, "startTime");
  const endTime = readStringProp(latestBackupRecord, "endTime");
  const startMs = parseIsoMs(startTime);
  const endMs = parseIsoMs(endTime);
  const durationSeconds =
    startMs !== null && endMs !== null && endMs >= startMs
      ? roundTwoDecimals((endMs - startMs) / MS_PER_SECOND)
      : null;
  const backupContext = asRecord(readProp(latestBackupRecord, "backupContext"));
  const recoveryPointAgeHours = computeRecoveryPointAgeHours(
    endTime ?? startTime,
    evaluatedAtIso
  );
  return {
    latestBackup: {
      name: readStringProp(latestBackupRecord, "name"),
      backupId: readStringProp(backupContext, "backupId"),
      startTime,
      endTime,
      durationSeconds,
    },
    recoveryPointAgeHours,
  };
};

interface CloudSqlBlockerInput {
  backupsEnabled: boolean;
  instance: CloudSqlInstanceSummary;
  latestBackup: CloudSqlBackupOperationSummary | null;
  recoveryPointAgeHours: number | null;
  within24HourRpo: boolean;
  backupsListAuthorized: boolean | null;
}

const collectCloudSqlBlockers = ({
  backupsEnabled,
  instance,
  latestBackup,
  recoveryPointAgeHours,
  within24HourRpo,
  backupsListAuthorized,
}: CloudSqlBlockerInput): string[] => {
  const blockers: string[] = [];
  if (!backupsEnabled) {
    blockers.push("Automated Cloud SQL backups are disabled.");
  }
  if (instance.state !== "RUNNABLE") {
    blockers.push(
      `Cloud SQL instance is ${instance.state ?? "UNKNOWN"} (activationPolicy=${instance.activationPolicy ?? "UNKNOWN"}).`
    );
  }
  if (latestBackup === null) {
    blockers.push("No completed BACKUP_VOLUME operation was observed.");
  } else if (recoveryPointAgeHours === null) {
    blockers.push("Latest backup is missing a valid completion timestamp.");
  } else if (!within24HourRpo) {
    blockers.push(
      `Latest backup age (${recoveryPointAgeHours}h) exceeds the ${MAX_RECOVERY_POINT_AGE_HOURS}h recovery-point target.`
    );
  }
  if (backupsListAuthorized === false) {
    blockers.push(
      "Cloud SQL backup list access is unauthorized for the active gcloud identity."
    );
  }
  return blockers;
};

/** Audit Cloud SQL instance and operations JSON against NFR-06 backup availability targets. */
export const evaluateCloudSqlBackupState = (
  instance: unknown,
  operations: unknown,
  evaluatedAtIso: string,
  options?: EvaluateCloudSqlBackupStateOptions
): CloudSqlBackupStateReport => {
  const evaluatedAtMs = Date.parse(evaluatedAtIso);
  if (!Number.isFinite(evaluatedAtMs)) {
    throw new TypeError(`Invalid evaluation timestamp: "${evaluatedAtIso}".`);
  }
  const instanceRecord = asRecord(instance);
  if (instanceRecord === undefined) {
    throw new TypeError("Cloud SQL instance metadata must be an object.");
  }
  if (!Array.isArray(operations)) {
    throw new TypeError("Cloud SQL operations list must be an array.");
  }

  const settings = asRecord(readProp(instanceRecord, "settings"));
  const backupConfig = asRecord(readProp(settings, "backupConfiguration"));
  const retentionSettings = asRecord(
    readProp(backupConfig, "backupRetentionSettings")
  );
  const instanceSummary = summarizeCloudSqlInstance(instanceRecord, settings);
  const backupsEnabled = readBooleanProp(backupConfig, "enabled") === true;

  const operationRecords: Record<string, unknown>[] = [];
  for (const item of operations) {
    const record = asRecord(item);
    if (record !== undefined) {
      operationRecords.push(record);
    }
  }

  const completedBackups = operationRecords.filter(
    (op) =>
      readStringProp(op, "operationType") === "BACKUP_VOLUME" &&
      readStringProp(op, "status") === "DONE" &&
      readProp(op, "error") === undefined
  );
  const { latestBackup, recoveryPointAgeHours } = summarizeLatestBackup(
    pickLatestRecordByTimestamp(completedBackups),
    evaluatedAtIso
  );

  const updateOps = operationRecords.filter(
    (op) => readStringProp(op, "operationType") === "UPDATE"
  );
  const latestUpdateRecord = pickLatestRecordByTimestamp(updateOps);
  const latestUpdate: CloudSqlUpdateOperationSummary | null =
    latestUpdateRecord === undefined
      ? null
      : {
          name: readStringProp(latestUpdateRecord, "name"),
          startTime: readStringProp(latestUpdateRecord, "startTime"),
          endTime: readStringProp(latestUpdateRecord, "endTime"),
          user: readStringProp(latestUpdateRecord, "user"),
        };

  const within24HourRpo =
    recoveryPointAgeHours !== null &&
    recoveryPointAgeHours <= MAX_RECOVERY_POINT_AGE_HOURS;
  const backupsListAuthorized = options?.backupsListAuthorized ?? null;
  const blockers = collectCloudSqlBlockers({
    backupsEnabled,
    instance: instanceSummary,
    latestBackup,
    recoveryPointAgeHours,
    within24HourRpo,
    backupsListAuthorized,
  });

  return {
    status: blockers.length === 0 ? "READY" : "BLOCKED",
    evaluatedAt: evaluatedAtIso,
    instance: instanceSummary,
    backups: {
      enabled: backupsEnabled,
      backupTier: readStringProp(backupConfig, "backupTier"),
      startTimeUtc: readStringProp(backupConfig, "startTime"),
      retainedBackups: readNumberProp(retentionSettings, "retainedBackups"),
      transactionLogRetentionDays: readNumberProp(
        backupConfig,
        "transactionLogRetentionDays"
      ),
      completedCount: completedBackups.length,
      latestBackup,
      recoveryPointAgeHours,
      within24HourRpo,
      backupsListAuthorized,
    },
    latestUpdate,
    blockers,
  };
};

export interface ExpectedMigrationEntry {
  tag: string;
  when: number;
  hash: string;
}

export interface AppliedMigrationRow {
  hash: string;
  createdAt: number;
}

export interface MigrationJournalComparison {
  matches: boolean;
  expectedCount: number;
  appliedCount: number;
  latestTag: string | null;
  missingTags: string[];
  unexpectedHashes: string[];
}

/** Verify applied database migration rows match the repository Drizzle journal in order. */
export const compareMigrationJournal = (
  expected: readonly ExpectedMigrationEntry[],
  applied: readonly AppliedMigrationRow[]
): MigrationJournalComparison => {
  const expectedHashes = new Set(expected.map((entry) => entry.hash));
  const appliedHashes = new Set(applied.map((row) => row.hash));
  const missingTags = expected
    .filter((entry) => !appliedHashes.has(entry.hash))
    .map((entry) => entry.tag);
  const unexpectedHashes = applied
    .filter((row) => !expectedHashes.has(row.hash))
    .map((row) => row.hash);

  let orderedExact = expected.length === applied.length;
  if (orderedExact) {
    for (const [index, entry] of expected.entries()) {
      const row = applied[index];
      if (
        row === undefined ||
        row.hash !== entry.hash ||
        row.createdAt !== entry.when
      ) {
        orderedExact = false;
        break;
      }
    }
  }

  return {
    matches:
      orderedExact && missingTags.length === 0 && unexpectedHashes.length === 0,
    expectedCount: expected.length,
    appliedCount: applied.length,
    latestTag: expected.at(-1)?.tag ?? null,
    missingTags,
    unexpectedHashes,
  };
};

const parseDatabaseUrl = (rawUrl: string, label: string): URL => {
  try {
    return new URL(rawUrl);
  } catch {
    throw new Error(
      `Invalid ${label} database URL for recovery isolation check.`
    );
  }
};

const normalizeEndpoint = (parsed: URL): string =>
  `${parsed.hostname.toLowerCase()}:${parsed.port || "5432"}${parsed.pathname}`;

/** Verify the recovery target is loopback-local, distinct from source, and never points to assessed Cloud SQL. */
export const assertIsolatedRecoveryTarget = ({
  sourceDatabaseUrl,
  targetDatabaseUrl,
  targetIdentifier,
}: IsolatedRecoveryTargetInput): void => {
  const source = parseDatabaseUrl(sourceDatabaseUrl, "source");
  const target = parseDatabaseUrl(targetDatabaseUrl, "target");
  const targetCandidates = [
    targetDatabaseUrl.toLowerCase(),
    targetIdentifier?.toLowerCase() ?? "",
  ];
  for (const identifier of ASSESSED_CLOUD_SQL_IDENTIFIERS) {
    const normalizedIdentifier = identifier.toLowerCase();
    for (const candidate of targetCandidates) {
      if (candidate.includes(normalizedIdentifier)) {
        throw new Error(
          `Recovery target references assessed database identifier "${identifier}".`
        );
      }
    }
  }
  if (!LOOPBACK_HOSTS.has(target.hostname.toLowerCase())) {
    throw new Error(
      `Isolated recovery target must use a loopback host; got "${target.hostname}".`
    );
  }
  if (normalizeEndpoint(source) === normalizeEndpoint(target)) {
    throw new Error(
      "Isolated recovery target must not match the source database endpoint."
    );
  }
};

/** Evaluate whether restore duration and recovery point age satisfy NFR-06 targets. */
export const evaluateRecoveryTiming = ({
  restoreDurationMs,
  recoveryPointAgeHours,
}: RecoveryTimingInput): RecoveryTimingReport => {
  if (!Number.isFinite(restoreDurationMs) || restoreDurationMs <= 0) {
    throw new TypeError(
      `Restore duration must be a finite positive number of milliseconds; got ${restoreDurationMs}.`
    );
  }
  if (!Number.isFinite(recoveryPointAgeHours) || recoveryPointAgeHours < 0) {
    throw new TypeError(
      `Recovery point age must be a finite non-negative number of hours; got ${recoveryPointAgeHours}.`
    );
  }
  const within60MinuteRto = restoreDurationMs <= MAX_RESTORE_DURATION_MS;
  const within24HourRpo = recoveryPointAgeHours <= MAX_RECOVERY_POINT_AGE_HOURS;
  return {
    restoreDurationMs,
    recoveryPointAgeHours,
    maxRestoreDurationMs: MAX_RESTORE_DURATION_MS,
    maxRecoveryPointAgeHours: MAX_RECOVERY_POINT_AGE_HOURS,
    within60MinuteRto,
    within24HourRpo,
    passesTargets: within60MinuteRto && within24HourRpo,
  };
};
