import { expect, test } from "vite-plus/test";

import {
  ASSESSED_CLOUD_SQL_IDENTIFIERS,
  ASSESSED_CLOUD_SQL_INSTANCE,
  ASSESSED_CLOUD_SQL_PRIMARY_IP,
  ASSESSED_CLOUD_SQL_PROJECT,
  LOOPBACK_HOSTS,
  MAX_RECOVERY_POINT_AGE_HOURS,
  MAX_RESTORE_DURATION_MS,
  assertIsolatedRecoveryTarget,
  compareMigrationJournal,
  computeRecoveryPointAgeHours,
  evaluateCloudSqlBackupState,
  evaluateRecoveryTiming,
} from "../scripts/recovery-audit";

test("evaluateRecoveryTiming accepts boundary recovery targets and rejects overruns or invalid inputs", () => {
  expect(
    evaluateRecoveryTiming({
      restoreDurationMs: MAX_RESTORE_DURATION_MS,
      recoveryPointAgeHours: MAX_RECOVERY_POINT_AGE_HOURS,
    })
  ).toEqual({
    restoreDurationMs: 3_600_000,
    recoveryPointAgeHours: 24,
    maxRestoreDurationMs: 3_600_000,
    maxRecoveryPointAgeHours: 24,
    within60MinuteRto: true,
    within24HourRpo: true,
    passesTargets: true,
  });

  expect(
    evaluateRecoveryTiming({
      restoreDurationMs: 3_600_001,
      recoveryPointAgeHours: 24,
    })
  ).toMatchObject({
    within60MinuteRto: false,
    within24HourRpo: true,
    passesTargets: false,
  });

  expect(
    evaluateRecoveryTiming({
      restoreDurationMs: 1200,
      recoveryPointAgeHours: 24.01,
    })
  ).toMatchObject({
    within60MinuteRto: true,
    within24HourRpo: false,
    passesTargets: false,
  });

  expect(() =>
    evaluateRecoveryTiming({ restoreDurationMs: 0, recoveryPointAgeHours: 0 })
  ).toThrow(TypeError);
  expect(() =>
    evaluateRecoveryTiming({
      restoreDurationMs: -1,
      recoveryPointAgeHours: 0,
    })
  ).toThrow(TypeError);
  expect(() =>
    evaluateRecoveryTiming({
      restoreDurationMs: Number.NaN,
      recoveryPointAgeHours: 0,
    })
  ).toThrow(TypeError);
  expect(() =>
    evaluateRecoveryTiming({
      restoreDurationMs: 1000,
      recoveryPointAgeHours: -0.01,
    })
  ).toThrow(TypeError);
  expect(() =>
    evaluateRecoveryTiming({
      restoreDurationMs: 1000,
      recoveryPointAgeHours: Number.POSITIVE_INFINITY,
    })
  ).toThrow(TypeError);
});

test("assertIsolatedRecoveryTarget permits distinct loopback targets and blocks same-endpoint, remote, or assessed targets", () => {
  expect(ASSESSED_CLOUD_SQL_IDENTIFIERS).toEqual([
    ASSESSED_CLOUD_SQL_INSTANCE,
    ASSESSED_CLOUD_SQL_PROJECT,
    ASSESSED_CLOUD_SQL_PRIMARY_IP,
  ]);
  expect(ASSESSED_CLOUD_SQL_IDENTIFIERS).toEqual([
    "sd31d6c61-pg",
    "cpe-se-course-2026",
    "35.240.253.74",
  ]);
  expect(LOOPBACK_HOSTS.has("127.0.0.1")).toBe(true);
  expect(LOOPBACK_HOSTS.has("localhost")).toBe(true);
  expect(LOOPBACK_HOSTS.has("::1")).toBe(true);

  expect(() => {
    assertIsolatedRecoveryTarget({
      sourceDatabaseUrl: "postgresql://postgres@127.0.0.1:54321/habitarc",
      targetDatabaseUrl: "postgresql://postgres@127.0.0.1:54322/habitarc",
      targetIdentifier: "habitarc-recovery-target",
    });
  }).not.toThrow();

  expect(() => {
    assertIsolatedRecoveryTarget({
      sourceDatabaseUrl: "postgresql://postgres@127.0.0.1/habitarc",
      targetDatabaseUrl: "postgresql://postgres@127.0.0.1:5432/habitarc",
    });
  }).toThrow(/isolated|same/iu);

  for (const identifier of ASSESSED_CLOUD_SQL_IDENTIFIERS) {
    expect(() => {
      assertIsolatedRecoveryTarget({
        sourceDatabaseUrl: "postgresql://postgres@127.0.0.1:54321/habitarc",
        targetDatabaseUrl: `postgresql://postgres@127.0.0.1:54322/${identifier}`,
      });
    }).toThrow(/assessed/iu);

    expect(() => {
      assertIsolatedRecoveryTarget({
        sourceDatabaseUrl: "postgresql://postgres@127.0.0.1:54321/habitarc",
        targetDatabaseUrl: "postgresql://postgres@127.0.0.1:54322/habitarc",
        targetIdentifier: `restore-${identifier.toUpperCase()}`,
      });
    }).toThrow(/assessed/iu);
  }

  expect(() => {
    assertIsolatedRecoveryTarget({
      sourceDatabaseUrl: "postgresql://postgres@127.0.0.1:54321/habitarc",
      targetDatabaseUrl: "postgresql://postgres@10.0.0.15:5432/habitarc",
    });
  }).toThrow(/loopback/iu);

  expect(() => {
    assertIsolatedRecoveryTarget({
      sourceDatabaseUrl: "not-a-url",
      targetDatabaseUrl: "postgresql://postgres@127.0.0.1:54322/habitarc",
    });
  }).toThrow(/invalid/iu);
});

test("evaluateCloudSqlBackupState distinguishes READY runnable backups from STOPPED, stale, disabled, or missing backups", () => {
  const baseInstance = {
    name: "sd31d6c61-pg",
    project: "cpe-se-course-2026",
    region: "asia-southeast1",
    gceZone: "asia-southeast1-c",
    databaseVersion: "POSTGRES_16",
    databaseInstalledVersion: "POSTGRES_16_15",
    state: "RUNNABLE",
    settings: {
      activationPolicy: "ALWAYS",
      availabilityType: "ZONAL",
      tier: "db-f1-micro",
      edition: "ENTERPRISE",
      dataDiskSizeGb: "10",
      dataDiskType: "PD_SSD",
      storageAutoResize: false,
      deletionProtectionEnabled: false,
      backupConfiguration: {
        enabled: true,
        backupTier: "STANDARD",
        startTime: "03:00",
        backupRetentionSettings: { retainedBackups: 7 },
        transactionLogRetentionDays: 7,
      },
    },
  };

  const healthyOps = [
    {
      name: "backup-op-old",
      operationType: "BACKUP_VOLUME",
      status: "DONE",
      startTime: "2026-12-09T03:30:00.000Z",
      endTime: "2026-12-09T03:31:30.000Z",
    },
    {
      name: "backup-op-new",
      operationType: "BACKUP_VOLUME",
      status: "DONE",
      startTime: "2026-12-10T04:00:00.000Z",
      endTime: "2026-12-10T04:01:20.000Z",
      backupContext: { backupId: "1796875200000" },
    },
    {
      name: "update-op-latest",
      operationType: "UPDATE",
      status: "DONE",
      startTime: "2026-12-09T01:00:00.000Z",
      endTime: "2026-12-09T01:01:00.000Z",
      user: "operator@example.test",
    },
  ];

  const readyReport = evaluateCloudSqlBackupState(
    baseInstance,
    healthyOps,
    "2026-12-10T10:01:20.000Z"
  );
  expect(readyReport).toEqual({
    status: "READY",
    evaluatedAt: "2026-12-10T10:01:20.000Z",
    instance: {
      name: "sd31d6c61-pg",
      project: "cpe-se-course-2026",
      region: "asia-southeast1",
      zone: "asia-southeast1-c",
      tier: "db-f1-micro",
      edition: "ENTERPRISE",
      databaseVersion: "POSTGRES_16",
      databaseInstalledVersion: "POSTGRES_16_15",
      dataDiskSizeGb: "10",
      dataDiskType: "PD_SSD",
      availabilityType: "ZONAL",
      storageAutoResize: false,
      deletionProtectionEnabled: false,
      state: "RUNNABLE",
      activationPolicy: "ALWAYS",
    },
    backups: {
      enabled: true,
      backupTier: "STANDARD",
      startTimeUtc: "03:00",
      retainedBackups: 7,
      transactionLogRetentionDays: 7,
      completedCount: 2,
      latestBackup: {
        name: "backup-op-new",
        backupId: "1796875200000",
        startTime: "2026-12-10T04:00:00.000Z",
        endTime: "2026-12-10T04:01:20.000Z",
        durationSeconds: 80,
      },
      recoveryPointAgeHours: 6,
      within24HourRpo: true,
      backupsListAuthorized: null,
    },
    latestUpdate: {
      name: "update-op-latest",
      startTime: "2026-12-09T01:00:00.000Z",
      endTime: "2026-12-09T01:01:00.000Z",
      user: "operator@example.test",
    },
    blockers: [],
  });

  const authorizedReady = evaluateCloudSqlBackupState(
    baseInstance,
    healthyOps,
    "2026-12-10T10:01:20.000Z",
    { backupsListAuthorized: true }
  );
  expect(authorizedReady.status).toBe("READY");
  expect(authorizedReady.backups.backupsListAuthorized).toBe(true);
  expect(authorizedReady.blockers).toEqual([]);

  const unauthorizedBlocked = evaluateCloudSqlBackupState(
    baseInstance,
    healthyOps,
    "2026-12-10T10:01:20.000Z",
    { backupsListAuthorized: false }
  );
  expect(unauthorizedBlocked.status).toBe("BLOCKED");
  expect(unauthorizedBlocked.backups.backupsListAuthorized).toBe(false);
  expect(unauthorizedBlocked.blockers).toEqual([
    "Cloud SQL backup list access is unauthorized for the active gcloud identity.",
  ]);

  const stoppedInstance = {
    ...baseInstance,
    state: "STOPPED",
    settings: {
      ...baseInstance.settings,
      activationPolicy: "NEVER",
    },
  };
  const staleOps = [
    {
      name: "abcda48c-933d-4ac9-981d-73e600000031",
      operationType: "BACKUP_VOLUME",
      status: "DONE",
      startTime: "2026-12-04T04:41:11.795Z",
      endTime: "2026-12-04T04:43:26.815Z",
      backupContext: { backupId: "1796353200000" },
    },
    {
      name: "c222e90c-314a-4095-a196-253b00000031",
      operationType: "UPDATE",
      status: "DONE",
      startTime: "2026-12-05T10:12:38.187Z",
      endTime: "2026-12-05T10:13:20.591Z",
      user: "cpe334test26@gmail.com",
    },
  ];
  const blockedReport = evaluateCloudSqlBackupState(
    stoppedInstance,
    staleOps,
    "2026-12-10T10:43:26.815Z"
  );
  expect(blockedReport.status).toBe("BLOCKED");
  expect(blockedReport.backups.recoveryPointAgeHours).toBe(150);
  expect(blockedReport.backups.within24HourRpo).toBe(false);
  expect(blockedReport.blockers).toHaveLength(2);
  expect(blockedReport.blockers[0]).toContain("STOPPED");
  expect(blockedReport.blockers[0]).toContain("NEVER");
  expect(blockedReport.blockers[1]).toContain("150");

  const disabledReport = evaluateCloudSqlBackupState(
    {
      ...baseInstance,
      settings: {
        ...baseInstance.settings,
        backupConfiguration: { enabled: false },
      },
    },
    [],
    "2026-12-10T10:00:00.000Z"
  );
  expect(disabledReport.status).toBe("BLOCKED");
  expect(disabledReport.backups.latestBackup).toBeNull();
  expect(disabledReport.backups.recoveryPointAgeHours).toBeNull();
  expect(disabledReport.backups.within24HourRpo).toBe(false);
  expect(disabledReport.blockers).toHaveLength(2);

  const failedAndDatelessReports = [
    evaluateCloudSqlBackupState(
      baseInstance,
      [
        {
          name: "backup-failed",
          operationType: "BACKUP_VOLUME",
          status: "DONE",
          startTime: "2026-12-10T09:00:00.000Z",
          endTime: "2026-12-10T09:01:00.000Z",
          error: { errors: [{ code: "INTERNAL_ERROR" }] },
        },
      ],
      "2026-12-10T10:00:00.000Z"
    ),
    evaluateCloudSqlBackupState(
      baseInstance,
      [
        {
          name: "backup-no-timestamp",
          operationType: "BACKUP_VOLUME",
          status: "DONE",
        },
      ],
      "2026-12-10T10:00:00.000Z"
    ),
  ];
  for (const report of failedAndDatelessReports) {
    expect(report.status).toBe("BLOCKED");
    expect(report.backups.within24HourRpo).toBe(false);
    expect(report.blockers.length).toBeGreaterThanOrEqual(1);
  }
  expect(failedAndDatelessReports[0]?.backups.completedCount).toBe(0);
  expect(failedAndDatelessReports[1]?.backups.recoveryPointAgeHours).toBeNull();
  expect(
    computeRecoveryPointAgeHours(
      "2026-12-10T04:00:00.000Z",
      "2026-12-10T10:30:00.000Z"
    )
  ).toBe(6.5);
  expect(
    computeRecoveryPointAgeHours("not-a-date", "2026-12-10T10:30:00.000Z")
  ).toBeNull();
});

test("compareMigrationJournal detects exact ordered matches, missing tags, and unexpected hashes", () => {
  const expected = [
    { tag: "0000_auth", when: 1000, hash: "hash-0" },
    { tag: "0001_account-timezone", when: 2000, hash: "hash-1" },
  ];

  expect(
    compareMigrationJournal(expected, [
      { hash: "hash-0", createdAt: 1000 },
      { hash: "hash-1", createdAt: 2000 },
    ])
  ).toEqual({
    matches: true,
    expectedCount: 2,
    appliedCount: 2,
    latestTag: "0001_account-timezone",
    missingTags: [],
    unexpectedHashes: [],
  });

  expect(
    compareMigrationJournal(expected, [{ hash: "hash-0", createdAt: 1000 }])
  ).toEqual({
    matches: false,
    expectedCount: 2,
    appliedCount: 1,
    latestTag: "0001_account-timezone",
    missingTags: ["0001_account-timezone"],
    unexpectedHashes: [],
  });

  expect(
    compareMigrationJournal(expected, [
      { hash: "hash-0", createdAt: 1000 },
      { hash: "hash-unexpected", createdAt: 2000 },
    ])
  ).toEqual({
    matches: false,
    expectedCount: 2,
    appliedCount: 2,
    latestTag: "0001_account-timezone",
    missingTags: ["0001_account-timezone"],
    unexpectedHashes: ["hash-unexpected"],
  });

  expect(
    compareMigrationJournal(expected, [
      { hash: "hash-1", createdAt: 2000 },
      { hash: "hash-0", createdAt: 1000 },
    ]).matches
  ).toBe(false);
});
