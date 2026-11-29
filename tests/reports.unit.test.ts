import { expect, test } from "vite-plus/test";

import { calculateReportWindow } from "../src/entries";

test("AC-F11-1: seven completed calendar dates include off-schedule activity and exclude today", () => {
  const report = calculateReportWindow({
    accountDate: "2026-11-16",
    startDate: "2026-11-02",
    archivedFrom: null,
    windowDays: 7,
    revisions: [
      {
        effectiveFrom: "2026-11-02",
        dailyTarget: 40,
        weekdays: [1, 2, 3, 4, 5],
      },
    ],
    dailyTotals: new Map([
      ["2026-11-08", 65],
      ["2026-11-09", 40],
      ["2026-11-10", 50],
      ["2026-11-11", 5],
      ["2026-11-12", 40],
      ["2026-11-15", 70],
      ["2026-11-16", 80],
    ]),
  });

  expect(report).toMatchObject({
    start: "2026-11-09",
    end: "2026-11-15",
    activityTotal: 205,
    scheduledDates: 5,
    completedDates: 3,
    completionRate: 0.6,
  });
  expect(report.days).toHaveLength(7);
  expect(report.days.at(-1)).toMatchObject({
    date: "2026-11-15",
    progress: { dailyTotal: 70, scheduled: false, completed: false },
  });
});

test("AC-F11-2: thirty dates intersect an archived Habit and apply its historical revisions", () => {
  const tracking = {
    accountDate: "2026-11-30",
    startDate: "2026-11-16",
    archivedFrom: "2026-11-21",
    revisions: [
      { effectiveFrom: "2026-11-16", dailyTarget: 40, weekdays: [1, 2] },
      { effectiveFrom: "2026-11-18", dailyTarget: 60, weekdays: [3, 5] },
    ],
    dailyTotals: new Map([
      ["2026-11-15", 999],
      ["2026-11-16", 40],
      ["2026-11-17", 30],
      ["2026-11-18", 40],
      ["2026-11-19", 75],
      ["2026-11-20", 75],
      ["2026-11-21", 120],
    ]),
  };

  const report = calculateReportWindow({ ...tracking, windowDays: 30 });
  expect(report).toMatchObject({
    start: "2026-10-31",
    end: "2026-11-29",
    activityTotal: 260,
    scheduledDates: 4,
    completedDates: 2,
    completionRate: 0.5,
  });
  expect(
    report.days.map(({ date, progress }) => [date, progress.dailyTarget])
  ).toEqual([
    ["2026-11-16", 40],
    ["2026-11-17", 40],
    ["2026-11-18", 60],
    ["2026-11-19", null],
    ["2026-11-20", 60],
  ]);
  expect(calculateReportWindow({ ...tracking, windowDays: 7 })).toMatchObject({
    activityTotal: 0,
    scheduledDates: 0,
    completedDates: 0,
    completionRate: null,
    days: [],
  });
});

test("AC-F11-2: a new Habit can have an empty period or only off-schedule activity", () => {
  const tracking = {
    startDate: "2026-11-29",
    archivedFrom: null,
    windowDays: 7 as const,
    revisions: [
      { effectiveFrom: "2026-11-29", dailyTarget: 40, weekdays: [1] },
    ],
    dailyTotals: new Map([["2026-11-29", 15]]),
  };

  expect(
    calculateReportWindow({ ...tracking, accountDate: "2026-11-29" })
  ).toMatchObject({
    activityTotal: 0,
    scheduledDates: 0,
    completedDates: 0,
    completionRate: null,
    days: [],
  });
  expect(
    calculateReportWindow({ ...tracking, accountDate: "2026-11-30" })
  ).toMatchObject({
    activityTotal: 15,
    scheduledDates: 0,
    completedDates: 0,
    completionRate: null,
    days: [{ date: "2026-11-29", progress: { scheduled: false } }],
  });
});
