/* eslint-disable no-await-in-loop -- Keyboard navigation steps execute sequentially. */
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { Pool } from "pg";

import { addCalendarDays } from "../src/calendar";
import { e2eDatabaseURL, e2ePassword, resetE2ERateLimits } from "./accounts";

test.beforeEach(resetE2ERateLimits);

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
  expect(focusStyle.outlineWidth).toBeGreaterThanOrEqual(2);
  expect(focusStyle.outlineColor).not.toBe("rgba(0, 0, 0, 0)");
};

const tabTo = async (page: Page, target: Locator, maxTabs = 80) => {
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
  const signOutButton = page.getByRole("button", {
    name: "Sign out",
    exact: true,
  });
  await signOutButton.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Sign in to Habitarc" })
  ).toBeVisible();
};

const createTemplate = async (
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
  await page
    .getByRole("button", { name: "Create Activity Template", exact: true })
    .click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
};

test("delivered screens meet WCAG 2.2 AA, keyboard navigation, 360px/1280px layout, and 200% zoom checks", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });

  // 1. Anonymous unavailable report route at 1280px.
  const anonReport = await page.goto("/reports");
  expect(anonReport?.status()).toBe(401);
  await expect(page).toHaveTitle("Progress reports · Habitarc");
  await expect(
    page.getByRole("heading", { name: "Report unavailable" })
  ).toBeVisible();
  await assertWcagAndReflow(page);

  // Navigate back via keyboard link.
  const backLink = page.getByRole("link", { name: "Back to workspace" });
  await tabTo(page, backLink);
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Sign in to Habitarc" })
  ).toBeVisible();

  // 2. Sign-in page: skip link, visible focus, invalid credential alert.
  await assertWcagAndReflow(page);
  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Skip to main content" });
  await expect(skipLink).toBeFocused();
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();

  await page.getByLabel("Email", { exact: true }).fill("a11y@example.test");
  await page.getByLabel("Password", { exact: true }).fill("wrong-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Email or password is incorrect"
  );
  await expect(page.getByLabel("Email", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true"
  );
  await assertWcagAndReflow(page);

  // 3. Program Manager workspace at 1280px: validation, edit/archive focus, axe scan.
  await signInByKeyboard(page, "manager@example.test");
  await assertWcagAndReflow(page);
  await page
    .getByRole("button", { name: "Create Activity Template", exact: true })
    .click();
  await expect(
    page.getByText("Enter a template name.", { exact: true })
  ).toBeVisible();
  await assertWcagAndReflow(page);

  await createTemplate(page, {
    name: "A11y Focus Study",
    unit: "minutes",
    minimum: "5",
    maximum: "45",
  });
  await createTemplate(page, {
    name: "A11y High Counts",
    unit: "counts",
    minimum: "1",
    maximum: "1000000",
  });
  await createTemplate(page, {
    name: "A11y Temp Retire",
    unit: "minutes",
    minimum: "5",
    maximum: "30",
  });

  const retireRow = page.getByRole("listitem").filter({
    has: page.getByRole("heading", { name: "A11y Temp Retire", exact: true }),
  });
  const editRetireBtn = retireRow.getByRole("button", {
    name: "Edit A11y Temp Retire",
    exact: true,
  });
  await tabTo(page, editRetireBtn);
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(
    retireRow.getByRole("textbox", { name: "Name", exact: true })
  ).toBeFocused();
  await assertVisibleFocus(page);
  await assertWcagAndReflow(page);
  await retireRow.getByRole("button", { name: "Cancel", exact: true }).click();

  const archiveRetireBtn = retireRow.getByRole("button", {
    name: "Archive A11y Temp Retire",
    exact: true,
  });
  await tabTo(page, archiveRetireBtn);
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(
    retireRow.getByRole("button", { name: "Cancel", exact: true })
  ).toBeFocused();
  await assertVisibleFocus(page);
  await assertWcagAndReflow(page);
  await retireRow
    .getByRole("button", { name: "Confirm archive", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText(
    "A11y Temp Retire was archived."
  );
  await signOutByKeyboard(page);

  // 4. Participant workspace at 360px mobile viewport: keyboard Habit setup, Today, History, Reports.
  await page.setViewportSize({ width: 360, height: 800 });
  await assertWcagAndReflow(page);
  await signInByKeyboard(page, "a11y@example.test");
  await assertWcagAndReflow(page);

  // Keyboard select template and verify Habit setup errors + creation.
  const studyTemplateBtn = page.getByRole("button", {
    name: /A11y Focus Study/u,
  });
  await tabTo(page, studyTemplateBtn);
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");

  const studyStartForm = page.getByRole("form", {
    name: "Start A11y Focus Study Habit",
  });
  await studyStartForm
    .getByRole("button", { name: "Start Habit", exact: true })
    .click();
  await expect(
    studyStartForm.getByText(
      "Daily Target must be a whole number from 5 to 1,440 minutes."
    )
  ).toBeVisible();
  await expect(
    studyStartForm.getByText("Choose at least one weekday, with no duplicates.")
  ).toBeVisible();
  await assertWcagAndReflow(page);

  await studyStartForm
    .getByRole("textbox", { name: "Daily Target", exact: true })
    .fill("60");
  for (const weekday of [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ]) {
    const checkbox = studyStartForm.getByRole("checkbox", {
      name: weekday,
      exact: true,
    });
    await checkbox.focus();
    await page.keyboard.press("Space");
  }
  await studyStartForm
    .getByRole("button", { name: "Start Habit", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Your Habit is saved.");

  // Start second Habit with max 1,000,000 counts to stress narrow/zoom layouts.
  const countsTemplateBtn = page.getByRole("button", {
    name: /A11y High Counts/u,
  });
  await countsTemplateBtn.focus();
  await page.keyboard.press("Enter");
  const countsStartForm = page.getByRole("form", {
    name: "Start A11y High Counts Habit",
  });
  await countsStartForm
    .getByRole("textbox", { name: "Daily Target", exact: true })
    .fill("1000000");
  for (const checkbox of await countsStartForm.getByRole("checkbox").all()) {
    await checkbox.check();
  }
  await countsStartForm
    .getByRole("button", { name: "Start Habit", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Your Habit is saved.");

  // Record entries on Today and validate error announcement + progress textual equivalent.
  const todayRegion = page.getByRole("region", { name: "Today", exact: true });
  const studyTodayCard = todayRegion
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "A11y Focus Study" }) });
  await studyTodayCard.getByRole("button", { name: "Add entry" }).click();
  await studyTodayCard.getByLabel("Amount (minutes)").fill("2");
  await studyTodayCard.getByRole("button", { name: "Save entry" }).click();
  await expect(studyTodayCard.getByLabel("Amount (minutes)")).toHaveAttribute(
    "aria-invalid",
    "true"
  );
  await assertWcagAndReflow(page);
  await studyTodayCard.getByLabel("Amount (minutes)").fill("30");
  await studyTodayCard.getByRole("button", { name: "Save entry" }).click();
  await expect(studyTodayCard.getByRole("status")).toContainText(
    "Saved 30 minutes."
  );
  await expect(
    studyTodayCard.getByRole("progressbar", {
      name: "A11y Focus Study daily progress",
    })
  ).toHaveAttribute("aria-valuetext", "30 of 60 minutes (50%)");

  const countsTodayCard = todayRegion
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "A11y High Counts" }) });
  await countsTodayCard.getByRole("button", { name: "Add entry" }).click();
  await countsTodayCard.getByLabel("Amount (counts)").fill("1000000");
  await countsTodayCard.getByRole("button", { name: "Save entry" }).click();
  await expect(countsTodayCard.getByRole("status")).toContainText(
    "Saved 1,000,000 counts."
  );

  // Open Goal Revision and Reminder error states in Your Habits at 360px.
  const habitsRegion = page.getByRole("region", {
    name: "Your Habits",
    exact: true,
  });
  const studyHabitItem = habitsRegion
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "A11y Focus Study" }) });
  await studyHabitItem
    .getByRole("button", { name: "Set Reminder", exact: true })
    .click();
  await studyHabitItem
    .getByRole("button", { name: "Save Reminder", exact: true })
    .click();
  await expect(
    studyHabitItem.getByText(/Enter a valid local time/u)
  ).toBeVisible();
  await assertWcagAndReflow(page);
  await studyHabitItem
    .getByRole("button", { name: "Close Reminder settings", exact: true })
    .click();

  await studyHabitItem
    .getByRole("button", { name: "Edit goal settings", exact: true })
    .click();
  await assertWcagAndReflow(page);
  await studyHabitItem
    .getByRole("button", { name: "Close goal settings", exact: true })
    .click();

  // Seed historical dates for History & Report tables so both views have dated activity.
  const dateLabel = await todayRegion.getByText(/Account date:/u).textContent();
  const accountDate = dateLabel?.match(/\d{4}-\d{2}-\d{2}/u)?.[0];
  if (accountDate === undefined) {
    throw new Error("Expected account date in Today region.");
  }
  const startHistoryDate = addCalendarDays(accountDate, -10);
  const yesterday = addCalendarDays(accountDate, -1);
  const twoDaysAgo = addCalendarDays(accountDate, -2);
  const pool = new Pool({ connectionString: e2eDatabaseURL().toString() });
  try {
    await pool.query(
      `UPDATE habit h
       SET start_date = $1::date
       FROM "user" u
       WHERE h.participant_id = u.id AND u.email = 'a11y@example.test'`,
      [startHistoryDate]
    );
    await pool.query(
      `UPDATE goal_revision gr
       SET effective_from = $1::date
       FROM habit h
       JOIN "user" u ON u.id = h.participant_id
       WHERE gr.habit_id = h.id AND u.email = 'a11y@example.test'`,
      [startHistoryDate]
    );
    await pool.query(
      `INSERT INTO activity_entry (id, habit_id, activity_date, amount)
       SELECT gen_random_uuid()::text, h.id, log.date::date, log.amount
       FROM habit h
       JOIN activity_template t ON t.id = h.template_id
       JOIN "user" u ON u.id = h.participant_id
       CROSS JOIN (VALUES
         ($1::date, 30),
         ($1::date, 30),
         ($2::date, 25)
       ) AS log(date, amount)
       WHERE u.email = 'a11y@example.test' AND t.name = 'A11y Focus Study'`,
      [twoDaysAgo, yesterday]
    );
    await pool.query(
      `INSERT INTO activity_entry (id, habit_id, activity_date, amount)
       SELECT gen_random_uuid()::text, h.id, $1::date, 1000000
       FROM habit h
       JOIN activity_template t ON t.id = h.template_id
       JOIN "user" u ON u.id = h.participant_id
       WHERE u.email = 'a11y@example.test' AND t.name = 'A11y High Counts'`,
      [yesterday]
    );
  } finally {
    await pool.end();
  }
  await page.reload();
  await assertWcagAndReflow(page);

  // Navigate to History by keyboard at 360px.
  const historyLink = studyHabitItem.getByRole("link", {
    name: "View history for A11y Focus Study",
  });
  await historyLink.focus();
  await assertVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(page).toHaveTitle("Habit history · Habitarc");
  await expect(
    page.getByRole("heading", { name: "A11y Focus Study history" })
  ).toBeVisible();
  await assertWcagAndReflow(page);

  // Keyboard edit & delete focus management in History.
  const todayHistorySection = page.getByRole("region", {
    name: accountDate,
    exact: true,
  });
  const editEntryBtn = todayHistorySection.getByRole("button", {
    name: /^Edit entry/u,
  });
  await editEntryBtn.focus();
  await page.keyboard.press("Enter");
  const amountField = todayHistorySection.getByLabel("Amount (minutes)");
  await expect(amountField).toBeFocused();
  await amountField.fill("2");
  await todayHistorySection
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(amountField).toHaveAttribute("aria-invalid", "true");
  await assertWcagAndReflow(page);
  await todayHistorySection
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(editEntryBtn).toBeFocused();

  const deleteEntryBtn = todayHistorySection.getByRole("button", {
    name: /^Delete entry/u,
  });
  await deleteEntryBtn.focus();
  await page.keyboard.press("Enter");
  const cancelDeleteBtn = todayHistorySection.getByRole("button", {
    name: "Cancel",
    exact: true,
  });
  await expect(cancelDeleteBtn).toBeFocused();
  await assertVisibleFocus(page);
  await assertWcagAndReflow(page);
  await page.keyboard.press("Enter");
  await expect(deleteEntryBtn).toBeFocused();

  // Navigate to Progress Report by keyboard at 360px.
  const reportNavLink = page.getByRole("link", {
    name: "View progress report",
  });
  await reportNavLink.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveTitle("Progress reports · Habitarc");
  await expect(
    page.getByRole("heading", { name: /A11y Focus Study progress report/u })
  ).toBeVisible();
  await assertWcagAndReflow(page);

  // Verify textual equivalents & table semantics for visual chart bars.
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

  // Switch to 30 dates + A11y High Counts by keyboard at 360px.
  const habitSelect = page.getByRole("combobox", { name: "Habit" });
  const countsOptionValue = await habitSelect
    .locator("option", { hasText: "A11y High Counts" })
    .getAttribute("value");
  if (countsOptionValue === null) {
    throw new Error("Expected A11y High Counts option in report filter.");
  }
  await habitSelect.selectOption(countsOptionValue);
  const periodSelect = page.getByRole("combobox", { name: "Period" });
  await periodSelect.focus();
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

  // 5. 200% browser zoom simulation (1280x800 physical / 640x400 CSS @ 2x DPR)
  // and 200% root text resize (1280x800 with html fontSize = 200%).
  const zoomContext = await browser.newContext({
    viewport: { width: 640, height: 400 },
    deviceScaleFactor: 2,
    storageState: await page.context().storageState(),
  });
  try {
    const zoomPage = await zoomContext.newPage();
    await zoomPage.goto("/");
    await expect(
      zoomPage.getByRole("region", { name: "Today", exact: true })
    ).toBeVisible();
    await assertWcagAndReflow(zoomPage);

    await zoomPage.goto(historyUrl);
    await expect(
      zoomPage.getByRole("heading", { name: /history$/u })
    ).toBeVisible();
    await assertWcagAndReflow(zoomPage);

    await zoomPage.goto(highCountsReportUrl);
    await expect(
      zoomPage.getByRole("heading", { name: /progress report$/u })
    ).toBeVisible();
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
    await assertWcagAndReflow(page);
  }
});
