// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";

import { ReportPanel } from "../src/components/report-panel";
import type { HabitReport } from "../src/entries";

test("the report picker distinguishes Habits with the same name and start date", () => {
  const selected: HabitReport["habit"] = {
    id: "reading",
    name: "Practice",
    unit: "minutes",
    startDate: "2026-11-16",
    archivedFrom: null,
  };
  const report: HabitReport = {
    habit: selected,
    habits: [
      selected,
      { ...selected, id: "problems", unit: "counts" },
      { ...selected, id: "spelling" },
    ],
    accountDate: "2026-11-16",
    timezone: "Asia/Bangkok",
    refreshInMs: 1000,
    windowDays: 7,
    window: {
      start: "2026-11-09",
      end: "2026-11-15",
      activityTotal: 0,
      completedDates: 0,
      scheduledDates: 0,
      completionRate: null,
      days: [],
    },
    streaks: { current: 0, longest: 0 },
  };

  render(<ReportPanel report={report} />);

  const options = within(screen.getByRole("combobox", { name: "Habit" }));
  expect(
    options.getByRole("option", {
      name: "Practice · minutes · started 2026-11-16 (1 of 2)",
      selected: true,
    })
  ).toHaveValue("reading");
  expect(
    options.getByRole("option", {
      name: "Practice · minutes · started 2026-11-16 (2 of 2)",
    })
  ).toHaveValue("spelling");
  expect(
    options.getByRole("option", {
      name: "Practice · counts · started 2026-11-16",
    })
  ).toHaveValue("problems");
});
