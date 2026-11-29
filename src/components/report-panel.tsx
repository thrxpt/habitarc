import { Button } from "#components/ui/button.tsx";
import { Field, FieldGroup, FieldLabel } from "#components/ui/field.tsx";

import { REPORT_PERIODS } from "../entries";
import type { HabitReport } from "../entries";
import { LifetimeStreaks } from "./lifetime-streaks";

const selectClassName =
  "border-input bg-card h-12 w-full min-w-0 rounded-lg border px-2.5 text-base md:text-sm";

const completionPercent = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 1,
});

const reportHabitOptions = ({ habits, accountDate }: HabitReport) => {
  const idsByLabel = new Map<string, string[]>();
  for (const { id, name, unit, startDate, archivedFrom } of habits) {
    const archived = archivedFrom !== null && archivedFrom <= accountDate;
    const label = `${name} · ${unit} · started ${startDate}${archived ? " (archived)" : ""}`;
    const ids = idsByLabel.get(label) ?? [];
    ids.push(id);
    idsByLabel.set(label, ids);
  }
  return [...idsByLabel].flatMap(([label, ids]) =>
    ids.map((id, index) => ({
      id,
      label:
        ids.length === 1 ? label : `${label} (${index + 1} of ${ids.length})`,
    }))
  );
};

const ReportFilters = ({ report }: { report: HabitReport }) => (
  <form
    action="/reports"
    aria-label="Report filters"
    className="mb-8"
    method="get"
  >
    <FieldGroup className="gap-4 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(11rem,auto)_auto] sm:items-end">
      <Field className="min-w-0">
        <FieldLabel htmlFor="report-habit">Habit</FieldLabel>
        <select
          className={selectClassName}
          defaultValue={report.habit.id}
          id="report-habit"
          name="habitId"
        >
          {reportHabitOptions(report).map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field className="min-w-0">
        <FieldLabel htmlFor="report-period">Period</FieldLabel>
        <select
          className={selectClassName}
          defaultValue={report.windowDays}
          id="report-period"
          name="days"
        >
          {REPORT_PERIODS.map((days) => (
            <option key={days} value={days}>
              {days} calendar dates
            </option>
          ))}
        </select>
      </Field>
      <Button
        className="self-start sm:self-end"
        size="lg"
        type="submit"
        variant="outline"
      >
        Apply filters
      </Button>
    </FieldGroup>
  </form>
);

const DailyActivity = ({
  days,
  unit,
}: {
  days: HabitReport["window"]["days"];
  unit: HabitReport["habit"]["unit"];
}) => {
  if (days.length === 0) {
    return (
      <p className="text-muted-foreground">
        This Habit had no tracking dates in the selected period.
      </p>
    );
  }

  const largestTotal = Math.max(
    1,
    ...days.map(({ progress }) => progress.dailyTotal)
  );

  return (
    <table className="w-full border-y text-left text-sm tabular-nums">
      <caption className="mb-3 caption-top text-left text-lg font-semibold">
        Daily activity
      </caption>
      <thead className="text-muted-foreground border-b">
        <tr>
          <th className="py-2 pr-3" scope="col">
            Date
          </th>
          <th className="w-[32%] py-2 pr-3" scope="col">
            Activity
          </th>
          <th className="py-2" scope="col">
            Completion
          </th>
        </tr>
      </thead>
      <tbody className="divide-y">
        {days.map(({ date, progress }) => (
          <tr key={date}>
            <th
              className="py-3 pr-3 align-top font-medium whitespace-nowrap"
              scope="row"
            >
              <time dateTime={date}>{date}</time>
            </th>
            <td className="py-3 pr-3 align-top">
              {progress.dailyTotal.toLocaleString("en-US")} {unit}
              <span
                aria-hidden="true"
                className="bg-muted mt-1.5 block h-1.5 overflow-hidden rounded-full"
              >
                <span
                  className="bg-primary block h-full"
                  style={{
                    width: `${(100 * progress.dailyTotal) / largestTotal}%`,
                  }}
                />
              </span>
            </td>
            <td className="py-3 align-top">
              {progress.dailyTarget === null ? (
                "Not scheduled"
              ) : (
                <>
                  {progress.completed ? "Completed" : "Missed"}
                  <span className="text-muted-foreground block">
                    {progress.percentage}% of{" "}
                    {progress.dailyTarget.toLocaleString("en-US")} {unit}
                  </span>
                </>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

export const ReportPanel = ({ report }: { report: HabitReport }) => {
  const { window, habit } = report;

  return (
    <div className="max-w-2xl">
      <ReportFilters report={report} />
      <section
        aria-labelledby="report-totals-heading"
        className="bg-card mb-6 rounded-lg border p-4"
      >
        <h2 id="report-totals-heading" className="text-lg font-semibold">
          Period totals
        </h2>
        <p className="text-muted-foreground mt-1 text-sm">
          <time dateTime={window.start}>{window.start}</time> to{" "}
          <time dateTime={window.end}>{window.end}</time>
          {" · "}
          {report.windowDays} calendar dates ending yesterday ({report.timezone}
          )
        </p>
        <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3">
          <div>
            <dt className="text-muted-foreground text-sm">Recorded activity</dt>
            <dd className="font-semibold tabular-nums">
              {window.activityTotal.toLocaleString("en-US")} {habit.unit}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-sm">Completed Days</dt>
            <dd className="font-semibold tabular-nums">
              {window.completedDates} of {window.scheduledDates} scheduled dates
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-sm">Completion Rate</dt>
            <dd className="font-semibold tabular-nums">
              {window.completionRate === null
                ? "Not scheduled"
                : completionPercent.format(window.completionRate)}
            </dd>
          </div>
        </dl>
      </section>
      <LifetimeStreaks streaks={report.streaks} />
      <DailyActivity days={window.days} unit={habit.unit} />
    </div>
  );
};
