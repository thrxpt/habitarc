/* eslint-disable no-await-in-loop -- Keyboard navigation steps execute sequentially. */
import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Browser, Locator, Page } from "@playwright/test";
import { and, eq, inArray } from "drizzle-orm";
import { Pool } from "pg";

import { addCalendarDays } from "../src/calendar";
import { createDatabase } from "../src/server/database";
import {
  activityEntry,
  activityTemplate,
  goalRevision,
  habit,
  user,
} from "../src/server/schema";
import { e2eDatabaseURL, e2ePassword, resetE2ERateLimits } from "./accounts";

test.beforeEach(resetE2ERateLimits);

const MIN_VISIBLE_OUTLINE_PX = 2;

const assertWcagAndReflow = async (page: Page) => {
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const blocking = axe.violations.filter(
    (violation) =>
      violation.impact === "critical" || violation.impact === "serious"
  );
  expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);

  const unnamedFieldsets = await page.evaluate(
    () =>
      [...document.querySelectorAll("fieldset")].filter(
        (fieldset) => fieldset.querySelector("legend") === null
      ).length
  );
  expect(unnamedFieldsets).toBe(0);

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
};

const assertVisibleFocus = async (page: Page) => {
  const focusStyle = await page.evaluate(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) {
      return {
        focused: false,
        outlineStyle: "none",
        outlineWidth: 0,
        outlineColor: "",
      };
    }
    const style = window.getComputedStyle(active);
    return {
      focused: true,
      outlineStyle: style.outlineStyle,
      outlineWidth: Number(style.outlineWidth.replace(/px$/u, "")),
      outlineColor: style.outlineColor,
    };
  });
  expect(focusStyle.focused).toBe(true);
  expect(focusStyle.outlineStyle).not.toBe("none");
  expect(focusStyle.outlineWidth).toBeGreaterThanOrEqual(
    MIN_VISIBLE_OUTLINE_PX
  );
  expect(focusStyle.outlineColor).not.toBe("rgba(0, 0, 0, 0)");
};

const assertFieldErrorAnnounced = async (
  input: Locator,
  expectedMessage: string | RegExp
) => {
  await expect(input).toHaveAttribute("aria-invalid", "true");
  const describedBy = await input.getAttribute("aria-describedby");
  if (describedBy === null || describedBy.length === 0) {
    throw new Error("Expected aria-describedby on invalid input.");
  }
  const alertTexts = await input.evaluate((_, rawIds) => {
    const ids = rawIds.split(/\s+/u).filter(Boolean);
    return ids
      .map((id) => document.querySelector(`#${id}`))
      .filter((node) => node !== null && node.getAttribute("role") === "alert")
      .map((node) => node?.textContent ?? "");
  }, describedBy);
  expect(alertTexts.length).toBeGreaterThan(0);
  const combined = alertTexts.join("\n");
  if (typeof expectedMessage === "string") {
    expect(combined).toContain(expectedMessage);
  } else {
    expect(combined).toMatch(expectedMessage);
  }
};

const tabTo = async (page: Page, target: Locator, maxTabs = 160) => {
  await expect(target).toBeEnabled();
  for (let step = 0; step < maxTabs; step += 1) {
    const reached = await target.evaluate(
      (element) => element === document.activeElement
    );
    if (reached) {
      return;
    }
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
};

const activateByKeyboard = async (page: Page, target: Locator) => {
  await tabTo(page, target);
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
};

const signInByKeyboard = async (page: Page, email: string) => {
  const emailInput = page.getByLabel("Email", { exact: true });
  await tabTo(page, emailInput);
  await assertVisibleFocus(page);
  await emailInput.fill(email);
  await page.keyboard.press("Tab");
  const passwordInput = page.getByLabel("Password", { exact: true });
  await expect(passwordInput).toBeFocused();
  await assertVisibleFocus(page);
  await passwordInput.fill(e2ePassword());
  await page.keyboard.press("Tab");
  const signInButton = page.getByRole("button", {
    name: "Sign in",
    exact: true,
  });
  await expect(signInButton).toBeFocused();
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Sign out", exact: true })
  ).toBeVisible();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
};

const signOutByKeyboard = async (page: Page) => {
  await activateByKeyboard(
    page,
    page.getByRole("button", { name: "Sign out", exact: true })
  );
  await expect(
    page.getByRole("heading", { name: "Sign in to Habitarc" })
  ).toBeVisible();
};

const createTemplateByKeyboard = async (
  page: Page,
  {
    name,
    unit,
    minimum,
    maximum,
  }: {
    name: string;
    unit: "minutes" | "counts";
    minimum: string;
    maximum: string;
  }
) => {
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page
    .getByRole("textbox", { name: "Description (optional)", exact: true })
    .fill(`Accessible ${name} description`);
  await page.getByLabel("Measurement Unit", { exact: true }).selectOption(unit);
  await page
    .getByRole("spinbutton", { name: "Minimum", exact: true })
    .fill(minimum);
  await page
    .getByRole("spinbutton", { name: "Maximum", exact: true })
    .fill(maximum);
  await activateByKeyboard(
    page,
    page.getByRole("button", { name: "Create Activity Template", exact: true })
  );
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
};

const verifySignInAndUnavailableReport = async (page: Page) => {
  const anonReport = await page.goto("/reports");
  expect(anonReport?.status()).toBe(401);
  await expect(page).toHaveTitle("Progress reports · Habitarc");
  await expect(
    page.getByRole("heading", { name: "Report unavailable" })
  ).toBeVisible();
  await assertWcagAndReflow(page);

  const backLink = page.getByRole("link", { name: "Back to workspace" });
  await tabTo(page, backLink);
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Sign in to Habitarc" })
  ).toBeVisible();

  await assertWcagAndReflow(page);
  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Skip to main content" });
  await expect(skipLink).toBeFocused();
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();

  await page.getByLabel("Email", { exact: true }).fill("a11y@example.test");
  await page.getByLabel("Password", { exact: true }).fill("wrong-password");
  await activateByKeyboard(
    page,
    page.getByRole("button", { name: "Sign in", exact: true })
  );
  await assertFieldErrorAnnounced(
    page.getByLabel("Email", { exact: true }),
    "Email or password is incorrect"
  );
  await assertWcagAndReflow(page);
};

const verifyManagerWorkspace = async (page: Page) => {
  await signInByKeyboard(page, "manager@example.test");
  await assertWcagAndReflow(page);
  await activateByKeyboard(
    page,
    page.getByRole("button", { name: "Create Activity Template", exact: true })
  );
  await assertFieldErrorAnnounced(
    page.getByRole("textbox", { name: "Name", exact: true }),
    "Enter a template name."
  );
  await assertWcagAndReflow(page);

  await createTemplateByKeyboard(page, {
    name: "A11y Focus Study",
    unit: "minutes",
    minimum: "5",
    maximum: "45",
  });
  await createTemplateByKeyboard(page, {
    name: "A11y High Counts",
    unit: "counts",
    minimum: "1",
    maximum: "1000000",
  });
  await createTemplateByKeyboard(page, {
    name: "A11y Archive Study",
    unit: "minutes",
    minimum: "5",
    maximum: "60",
  });
  await createTemplateByKeyboard(page, {
    name: "A11y Temp Retire",
    unit: "minutes",
    minimum: "5",
    maximum: "30",
  });

  await page.setViewportSize({ width: 360, height: 800 });
  await assertWcagAndReflow(page);

  const retireRow = page.getByRole("listitem").filter({
    has: page.getByRole("heading", { name: "A11y Temp Retire", exact: true }),
  });
  await tabTo(
    page,
    retireRow.getByRole("button", {
      name: "Edit A11y Temp Retire",
      exact: true,
    })
  );
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(
    retireRow.getByRole("textbox", { name: "Name", exact: true })
  ).toBeFocused();
  await assertVisibleFocus(page);
  await assertWcagAndReflow(page);
  await activateByKeyboard(
    page,
    retireRow.getByRole("button", { name: "Cancel", exact: true })
  );

  await tabTo(
    page,
    retireRow.getByRole("button", {
      name: "Archive A11y Temp Retire",
      exact: true,
    })
  );
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(
    retireRow.getByRole("button", { name: "Cancel", exact: true })
  ).toBeFocused();
  await assertVisibleFocus(page);
  await assertWcagAndReflow(page);
  await activateByKeyboard(
    page,
    retireRow.getByRole("button", { name: "Confirm archive", exact: true })
  );
  await expect(page.getByRole("status")).toContainText(
    "A11y Temp Retire was archived."
  );
  await signOutByKeyboard(page);
};

const startHabitByKeyboard = async (
  page: Page,
  templateName: string,
  target: string,
  weekdays: readonly string[]
) => {
  await activateByKeyboard(
    page,
    page.getByRole("button", { name: new RegExp(templateName, "u") })
  );
  const startForm = page.getByRole("form", {
    name: `Start ${templateName} Habit`,
  });
  await startForm
    .getByRole("textbox", { name: "Daily Target", exact: true })
    .fill(target);
  for (const weekday of weekdays) {
    const checkbox = startForm.getByRole("checkbox", {
      name: weekday,
      exact: true,
    });
    await tabTo(page, checkbox);
    await assertVisibleFocus(page);
    await page.keyboard.press("Space");
  }
  await activateByKeyboard(
    page,
    startForm.getByRole("button", { name: "Start Habit", exact: true })
  );
  await expect(page.getByRole("alert")).toContainText("Your Habit is saved.");
};

const seedHistoricalEntriesWithDrizzle = async (accountDate: string) => {
  const startHistoryDate = addCalendarDays(accountDate, -10);
  const yesterday = addCalendarDays(accountDate, -1);
  const twoDaysAgo = addCalendarDays(accountDate, -2);
  const pool = new Pool({ connectionString: e2eDatabaseURL().toString() });
  const database = createDatabase(pool);
  try {
    const [participant] = await database
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, "a11y@example.test"));
    if (participant === undefined) {
      throw new Error("Expected a11y@example.test account.");
    }
    const ownedHabits = await database
      .select({ id: habit.id, templateName: activityTemplate.name })
      .from(habit)
      .innerJoin(activityTemplate, eq(habit.templateId, activityTemplate.id))
      .where(eq(habit.participantId, participant.id));
    const habitIds = ownedHabits.map((row) => row.id);
    await database
      .update(habit)
      .set({ startDate: startHistoryDate })
      .where(inArray(habit.id, habitIds));
    await database
      .update(goalRevision)
      .set({ effectiveFrom: startHistoryDate })
      .where(
        and(
          inArray(goalRevision.habitId, habitIds),
          eq(goalRevision.effectiveFrom, accountDate)
        )
      );

    const studyHabit = ownedHabits.find(
      (row) => row.templateName === "A11y Focus Study"
    );
    const countsHabit = ownedHabits.find(
      (row) => row.templateName === "A11y High Counts"
    );
    if (studyHabit === undefined || countsHabit === undefined) {
      throw new Error("Expected seeded Habits for a11y@example.test.");
    }
    await database.insert(activityEntry).values([
      {
        id: randomUUID(),
        habitId: studyHabit.id,
        activityDate: twoDaysAgo,
        amount: 30,
      },
      {
        id: randomUUID(),
        habitId: studyHabit.id,
        activityDate: twoDaysAgo,
        amount: 30,
      },
      {
        id: randomUUID(),
        habitId: studyHabit.id,
        activityDate: yesterday,
        amount: 25,
      },
      {
        id: randomUUID(),
        habitId: countsHabit.id,
        activityDate: yesterday,
        amount: 1_000_000,
      },
    ]);
  } finally {
    await pool.end();
  }
  return { yesterday, twoDaysAgo };
};

const verifyParticipantWorkspaceAndForms = async (page: Page) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await assertWcagAndReflow(page);
  await signInByKeyboard(page, "a11y@example.test");
  await assertWcagAndReflow(page);

  const studyTemplateBtn = page.getByRole("button", {
    name: /A11y Focus Study/u,
  });
  await tabTo(page, studyTemplateBtn);
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");

  const studyStartForm = page.getByRole("form", {
    name: "Start A11y Focus Study Habit",
  });
  await activateByKeyboard(
    page,
    studyStartForm.getByRole("button", { name: "Start Habit", exact: true })
  );
  await assertFieldErrorAnnounced(
    studyStartForm.getByRole("textbox", { name: "Daily Target", exact: true }),
    "Daily Target must be a whole number from 5 to 1,440 minutes."
  );
  await assertFieldErrorAnnounced(
    studyStartForm.getByRole("checkbox", { name: "Monday", exact: true }),
    "Choose at least one weekday, with no duplicates."
  );
  await assertWcagAndReflow(page);
  await activateByKeyboard(page, studyTemplateBtn);

  const allDays = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ];
  await startHabitByKeyboard(page, "A11y Focus Study", "60", allDays);
  await assertWcagAndReflow(page);
  await startHabitByKeyboard(page, "A11y High Counts", "1000000", allDays);
  await startHabitByKeyboard(page, "A11y Archive Study", "20", ["Monday"]);

  const todayRegion = page.getByRole("region", { name: "Today", exact: true });
  const studyTodayCard = todayRegion
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "A11y Focus Study" }) });
  await activateByKeyboard(
    page,
    studyTodayCard.getByRole("button", { name: "Add entry" })
  );
  await studyTodayCard.getByLabel("Amount (minutes)").fill("2");
  await activateByKeyboard(
    page,
    studyTodayCard.getByRole("button", { name: "Save entry" })
  );
  await assertFieldErrorAnnounced(
    studyTodayCard.getByLabel("Amount (minutes)"),
    "Amount must be a whole number from 5 to 45 minutes."
  );
  await assertWcagAndReflow(page);

  await studyTodayCard.getByLabel("Amount (minutes)").fill("30");
  await activateByKeyboard(
    page,
    studyTodayCard.getByRole("button", { name: "Save entry" })
  );
  await expect(studyTodayCard.getByRole("status")).toContainText(
    "Saved 30 minutes."
  );
  await expect(
    studyTodayCard.getByRole("progressbar", {
      name: "A11y Focus Study daily progress",
    })
  ).toHaveAttribute("aria-valuetext", "30 of 60 minutes (50%)");

  await studyTodayCard.getByLabel("Amount (minutes)").fill("10");
  await activateByKeyboard(
    page,
    studyTodayCard.getByRole("button", { name: "Save entry" })
  );
  await expect(studyTodayCard.getByRole("status")).toContainText(
    "Today’s total: 40 minutes."
  );

  const countsTodayCard = todayRegion
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "A11y High Counts" }) });
  await activateByKeyboard(
    page,
    countsTodayCard.getByRole("button", { name: "Add entry" })
  );
  await countsTodayCard.getByLabel("Amount (counts)").fill("1000000");
  await activateByKeyboard(
    page,
    countsTodayCard.getByRole("button", { name: "Save entry" })
  );
  await expect(countsTodayCard.getByRole("status")).toContainText(
    "Saved 1,000,000 counts."
  );
  await expect(
    countsTodayCard.getByRole("progressbar", {
      name: "A11y High Counts daily progress",
    })
  ).toHaveAttribute("aria-valuetext", "1,000,000 of 1,000,000 counts (100%)");

  const habitsRegion = page.getByRole("region", {
    name: "Your Habits",
    exact: true,
  });
  const studyHabitItem = habitsRegion
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "A11y Focus Study" }) });
  await activateByKeyboard(
    page,
    studyHabitItem.getByRole("button", { name: "Set Reminder", exact: true })
  );
  await activateByKeyboard(
    page,
    studyHabitItem.getByRole("button", { name: "Save Reminder", exact: true })
  );
  await assertFieldErrorAnnounced(
    studyHabitItem.getByLabel(/Reminder time/u),
    /Enter a valid local time/u
  );
  await assertWcagAndReflow(page);
  await studyHabitItem.getByLabel(/Reminder time/u).fill("18:00");
  await activateByKeyboard(
    page,
    studyHabitItem.getByRole("button", { name: "Save Reminder", exact: true })
  );
  await expect(studyHabitItem).toContainText("18:00 (Asia/Bangkok)");

  await activateByKeyboard(
    page,
    studyHabitItem.getByRole("button", {
      name: "Edit goal settings",
      exact: true,
    })
  );
  await assertWcagAndReflow(page);
  await studyHabitItem
    .getByRole("textbox", { name: "Daily Target", exact: true })
    .fill("65");
  await activateByKeyboard(
    page,
    studyHabitItem.getByRole("button", {
      name: "Save tomorrow’s settings",
      exact: true,
    })
  );
  await expect(studyHabitItem).toContainText("Pending settings from");

  const archiveHabitItem = habitsRegion
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "A11y Archive Study" }) });
  await activateByKeyboard(
    page,
    archiveHabitItem.getByRole("button", { name: "Archive Habit", exact: true })
  );
  await expect(
    archiveHabitItem.getByRole("button", { name: "Cancel", exact: true })
  ).toBeFocused();
  await assertVisibleFocus(page);
  await assertWcagAndReflow(page);
  await activateByKeyboard(
    page,
    archiveHabitItem.getByRole("button", {
      name: "Confirm archive",
      exact: true,
    })
  );
  await expect(archiveHabitItem).toContainText("Archive begins");

  await page.setViewportSize({ width: 1280, height: 800 });
  await assertWcagAndReflow(page);
  await page.setViewportSize({ width: 360, height: 800 });

  const dateLabel = await todayRegion.getByText(/Account date:/u).textContent();
  const accountDate = dateLabel?.match(/\d{4}-\d{2}-\d{2}/u)?.[0];
  if (accountDate === undefined) {
    throw new Error("Expected account date in Today region.");
  }
  const { yesterday, twoDaysAgo } =
    await seedHistoricalEntriesWithDrizzle(accountDate);
  await page.reload();
  await assertWcagAndReflow(page);

  return { accountDate, yesterday, twoDaysAgo };
};

const verifyHistoryAndReportPages = async (
  page: Page,
  {
    accountDate,
    yesterday,
    twoDaysAgo,
  }: { accountDate: string; yesterday: string; twoDaysAgo: string }
) => {
  const habitsRegion = page.getByRole("region", {
    name: "Your Habits",
    exact: true,
  });
  const studyHabitItem = habitsRegion
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "A11y Focus Study" }) });
  await activateByKeyboard(
    page,
    studyHabitItem.getByRole("link", {
      name: "View history for A11y Focus Study",
    })
  );
  await expect(page).toHaveTitle("Habit history · Habitarc");
  await expect(
    page.getByRole("heading", { name: "A11y Focus Study history" })
  ).toBeVisible();
  await assertWcagAndReflow(page);

  const todayHistorySection = page.getByRole("region", {
    name: accountDate,
    exact: true,
  });
  const editEntryBtn = todayHistorySection
    .getByRole("button", { name: /^Edit entry/u })
    .first();
  await activateByKeyboard(page, editEntryBtn);
  const amountField = todayHistorySection.getByLabel("Amount (minutes)");
  await expect(amountField).toBeFocused();
  await amountField.fill("2");
  await activateByKeyboard(
    page,
    todayHistorySection.getByRole("button", {
      name: "Save changes",
      exact: true,
    })
  );
  await assertFieldErrorAnnounced(
    amountField,
    "Amount must be a whole number from 5 to 45 minutes."
  );
  await assertWcagAndReflow(page);
  await activateByKeyboard(
    page,
    todayHistorySection.getByRole("button", { name: "Cancel", exact: true })
  );
  await expect(editEntryBtn).toBeFocused();

  const deleteEntryBtn = todayHistorySection.getByRole("button", {
    name: /^Delete entry for 10 minutes/u,
  });
  await activateByKeyboard(page, deleteEntryBtn);
  const cancelDeleteBtn = todayHistorySection.getByRole("button", {
    name: "Cancel",
    exact: true,
  });
  await expect(cancelDeleteBtn).toBeFocused();
  await assertVisibleFocus(page);
  await assertWcagAndReflow(page);
  await page.keyboard.press("Enter");
  await expect(deleteEntryBtn).toBeFocused();

  await activateByKeyboard(page, deleteEntryBtn);
  await activateByKeyboard(
    page,
    todayHistorySection.getByRole("button", {
      name: "Confirm deletion",
      exact: true,
    })
  );
  await expect(page.getByRole("status")).toContainText("Entry deleted.");

  await activateByKeyboard(
    page,
    page.getByRole("link", { name: "View progress report" })
  );
  await expect(page).toHaveTitle("Progress reports · Habitarc");
  await expect(
    page.getByRole("heading", { name: /A11y Focus Study progress report/u })
  ).toBeVisible();
  await assertWcagAndReflow(page);

  const table = page.getByRole("table", { name: "Daily activity" });
  await expect(table.locator("caption")).toHaveText("Daily activity");
  await expect(
    table.getByRole("row", { name: new RegExp(twoDaysAgo, "u") })
  ).toContainText("60 minutes");
  await expect(
    table.getByRole("row", { name: new RegExp(twoDaysAgo, "u") })
  ).toContainText("Completed");
  await expect(
    table.getByRole("row", { name: new RegExp(yesterday, "u") })
  ).toContainText("Missed");

  const habitSelect = page.getByRole("combobox", { name: "Habit" });
  const countsOptionValue = await habitSelect
    .locator("option", { hasText: "A11y High Counts" })
    .getAttribute("value");
  if (countsOptionValue === null) {
    throw new Error("Expected A11y High Counts option in report filter.");
  }
  await tabTo(page, habitSelect);
  await assertVisibleFocus(page);
  await habitSelect.selectOption(countsOptionValue);
  const periodSelect = page.getByRole("combobox", { name: "Period" });
  await tabTo(page, periodSelect);
  await assertVisibleFocus(page);
  await page.keyboard.press("3");
  await expect(periodSelect).toHaveValue("30");
  await page.keyboard.press("Tab");
  const applyBtn = page.getByRole("button", { name: "Apply filters" });
  await expect(applyBtn).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: /A11y High Counts progress report/u })
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Period totals" })
  ).toContainText("1,000,000 counts");
  await assertWcagAndReflow(page);

  const highCountsReportUrl = page.url();
  const historyUrl = await page
    .getByRole("link", { name: "View history" })
    .getAttribute("href");
  if (historyUrl === null) {
    throw new Error("Expected View history link on report page.");
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  const desktopPeriod = page.getByRole("combobox", { name: "Period" });
  await tabTo(page, desktopPeriod);
  await assertVisibleFocus(page);
  await page.keyboard.press("7");
  await expect(desktopPeriod).toHaveValue("7");
  await page.keyboard.press("Tab");
  const desktopApply = page.getByRole("button", { name: "Apply filters" });
  await expect(desktopApply).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("region", { name: "Period totals" })
  ).toContainText("7 calendar dates");
  await assertWcagAndReflow(page);

  await activateByKeyboard(
    page,
    page.getByRole("link", { name: "View history" })
  );
  await expect(page).toHaveTitle("Habit history · Habitarc");
  await expect(page.getByRole("heading", { name: /history$/u })).toBeVisible();
  await assertWcagAndReflow(page);

  return { historyUrl, highCountsReportUrl };
};

const verifyZoomAndTextResize = async (
  page: Page,
  browser: Browser,
  historyUrl: string,
  highCountsReportUrl: string
) => {
  const zoomContext = await browser.newContext({
    viewport: { width: 640, height: 400 },
    deviceScaleFactor: 2,
    storageState: await page.context().storageState(),
  });
  try {
    const zoomPage = await zoomContext.newPage();
    await zoomPage.goto("/");
    await expect(
      zoomPage.getByRole("button", { name: "Sign out", exact: true })
    ).toBeEnabled();
    const today = zoomPage.getByRole("region", { name: "Today", exact: true });
    await expect(today).toBeVisible();
    const studyToday = today.getByRole("listitem").filter({
      has: zoomPage.getByRole("heading", { name: "A11y Focus Study" }),
    });
    await activateByKeyboard(
      zoomPage,
      studyToday.getByRole("button", { name: "Add entry" })
    );
    await studyToday.getByLabel("Amount (minutes)").fill("5");
    await activateByKeyboard(
      zoomPage,
      studyToday.getByRole("button", { name: "Save entry" })
    );
    await expect(
      studyToday.getByRole("status").filter({ hasText: "Saved 5 minutes." })
    ).toBeVisible();
    await assertWcagAndReflow(zoomPage);

    await zoomPage.goto(historyUrl);
    await expect(
      zoomPage.getByRole("button", { name: "Sign out", exact: true })
    ).toBeEnabled();
    await expect(
      zoomPage.getByRole("heading", { name: /history$/u })
    ).toBeVisible();
    await assertWcagAndReflow(zoomPage);

    await zoomPage.goto(highCountsReportUrl);
    await expect(
      zoomPage.getByRole("button", { name: "Sign out", exact: true })
    ).toBeEnabled();
    await expect(
      zoomPage.getByRole("heading", { name: /progress report$/u })
    ).toBeVisible();
    const zoomPeriod = zoomPage.getByRole("combobox", { name: "Period" });
    await tabTo(zoomPage, zoomPeriod);
    await assertVisibleFocus(zoomPage);
    await zoomPage.keyboard.press("7");
    await expect(zoomPeriod).toHaveValue("7");
    await activateByKeyboard(
      zoomPage,
      zoomPage.getByRole("button", { name: "Apply filters" })
    );
    await expect(
      zoomPage.getByRole("region", { name: "Period totals" })
    ).toContainText("7 calendar dates");
    await assertWcagAndReflow(zoomPage);
  } finally {
    await zoomContext.close();
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  for (const url of ["/", historyUrl, highCountsReportUrl]) {
    await page.goto(url);
    await expect(
      page.getByRole("button", { name: "Sign out", exact: true })
    ).toBeEnabled();
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    if (url === "/") {
      await activateByKeyboard(
        page,
        page
          .getByRole("region", { name: "Today", exact: true })
          .getByRole("button", { name: "Add entry" })
          .first()
      );
    }
    await assertWcagAndReflow(page);
  }
};

test("delivered screens meet WCAG 2.2 AA, keyboard navigation, 360px/1280px layout, and 200% zoom checks", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });

  await verifySignInAndUnavailableReport(page);
  await verifyManagerWorkspace(page);
  const dates = await verifyParticipantWorkspaceAndForms(page);
  const { historyUrl, highCountsReportUrl } = await verifyHistoryAndReportPages(
    page,
    dates
  );
  await verifyZoomAndTextResize(page, browser, historyUrl, highCountsReportUrl);
});
