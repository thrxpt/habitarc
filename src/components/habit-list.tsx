import { useEffect, useRef, useState } from "react";

import { addCalendarDays } from "../calendar";
import { formatSchedule } from "../habits";
import type {
  ArchiveHabitDraft,
  ArchiveHabitResponse,
  GoalRevisionDraft,
  GoalRevisionResponse,
  Habit,
  HabitWorkspace,
  ReminderDraft,
  SetReminderResponse,
} from "../habits";
import { formatTemplateRange } from "../templates";
import { GoalRevisionForm } from "./goal-revision-form";
import { HabitArchiveForm } from "./habit-archive-form";
import { HabitReminderForm } from "./habit-reminder-form";

const formatTrackingPeriod = (habit: Habit, accountDate: string): string => {
  const start = `Started ${habit.startDate}`;
  if (habit.archivedFrom === null) {
    return start;
  }
  const label =
    habit.archivedFrom > accountDate ? "Archive begins" : "Archived from";
  return `${start} · ${label} ${habit.archivedFrom}`;
};

interface ArchiveNotice {
  templateName: string;
  archivedFrom: string;
}

const formatArchiveNotice = (
  notice: ArchiveNotice,
  accountDate: string
): string =>
  notice.archivedFrom > accountDate
    ? `${notice.templateName} is scheduled to end on ${notice.archivedFrom} (exclusive). Today remains active.`
    : `${notice.templateName} was archived from ${notice.archivedFrom} (exclusive). Its history remains available.`;

export const HabitList = ({
  workspace,
  onReviseGoal,
  onArchiveHabit,
  onSetReminder,
}: {
  workspace: HabitWorkspace;
  onReviseGoal?: (draft: GoalRevisionDraft) => Promise<GoalRevisionResponse>;
  onArchiveHabit?: (draft: ArchiveHabitDraft) => Promise<ArchiveHabitResponse>;
  onSetReminder?: (draft: ReminderDraft) => Promise<SetReminderResponse>;
}) => {
  const tomorrow = addCalendarDays(workspace.accountDate, 1);
  const [archiveStatus, setArchiveStatus] = useState<ArchiveNotice | null>(
    null
  );
  const archiveNotice = useRef<HTMLOutputElement>(null);

  useEffect(() => {
    if (archiveStatus !== null) {
      archiveNotice.current?.focus();
    }
  }, [archiveStatus]);

  return (
    <section className="mt-12 max-w-2xl" aria-labelledby="habit-list-heading">
      <h2
        id="habit-list-heading"
        className="mb-3 text-[23px] leading-[1.3] font-[650]"
      >
        Your Habits
      </h2>
      <p className="text-muted-foreground mb-6 text-sm">
        Account date: {workspace.accountDate} ({workspace.timezone})
      </p>
      {archiveStatus !== null && (
        <output
          ref={archiveNotice}
          tabIndex={-1}
          className="mb-4 block text-sm"
        >
          {formatArchiveNotice(archiveStatus, workspace.accountDate)}
        </output>
      )}
      {workspace.items.length === 0 ? (
        <p className="text-muted-foreground">
          Choose an Activity Template below to start your first Habit.
        </p>
      ) : (
        <ul className="divide-y border-y">
          {workspace.items.map((habit) => {
            const activeToday =
              habit.archivedFrom === null ||
              habit.archivedFrom > workspace.accountDate;
            const activeTomorrow =
              habit.archivedFrom === null || habit.archivedFrom > tomorrow;
            return (
              <li id={`habit-${habit.id}`} key={habit.id} className="py-5">
                <h3 className="mb-2 text-lg font-[650]">
                  {habit.template.name}
                </h3>
                <dl className="flex flex-col gap-3">
                  <div>
                    <dt className="text-muted-foreground text-sm">
                      Current Daily Target
                    </dt>
                    <dd>
                      {habit.goal.dailyTarget.toLocaleString("en-US")}{" "}
                      {habit.template.unit}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-sm">
                      Current Schedule
                    </dt>
                    <dd>{formatSchedule(habit.goal.weekdays)}</dd>
                  </div>
                  {habit.pendingGoal !== null && (
                    <div>
                      <dt className="text-muted-foreground text-sm">
                        Pending settings from {habit.pendingGoal.effectiveFrom}
                      </dt>
                      <dd>
                        {habit.pendingGoal.dailyTarget.toLocaleString("en-US")}{" "}
                        {habit.template.unit} ·{" "}
                        {formatSchedule(habit.pendingGoal.weekdays)}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt className="text-muted-foreground text-sm">
                      Per-entry range
                    </dt>
                    <dd>{formatTemplateRange(habit.template)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-sm">
                      Tracking period
                    </dt>
                    <dd>
                      {formatTrackingPeriod(habit, workspace.accountDate)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-sm">Reminder</dt>
                    <dd>
                      {habit.reminderTime === null
                        ? "Off"
                        : `${habit.reminderTime} (${workspace.timezone}) · In-app only`}
                    </dd>
                  </div>
                </dl>
                {onReviseGoal !== undefined && activeTomorrow && (
                  <GoalRevisionForm
                    habit={habit}
                    tomorrow={tomorrow}
                    timezone={workspace.timezone}
                    onReviseGoal={onReviseGoal}
                  />
                )}
                {onSetReminder !== undefined && activeToday && (
                  <HabitReminderForm
                    habit={habit}
                    timezone={workspace.timezone}
                    onSetReminder={onSetReminder}
                  />
                )}
                {onArchiveHabit !== undefined &&
                  habit.archivedFrom === null && (
                    <HabitArchiveForm
                      habit={habit}
                      accountDate={workspace.accountDate}
                      tomorrow={tomorrow}
                      timezone={workspace.timezone}
                      onArchiveHabit={onArchiveHabit}
                      onArchived={(archivedFrom) => {
                        setArchiveStatus({
                          templateName: habit.template.name,
                          archivedFrom,
                        });
                      }}
                    />
                  )}
                <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-sm">
                  <a
                    href={`/habits/${encodeURIComponent(habit.id)}/history`}
                    className="underline"
                  >
                    View history
                    <span className="sr-only"> for {habit.template.name}</span>
                  </a>
                  <a
                    href={`/reports?habitId=${encodeURIComponent(habit.id)}`}
                    className="underline"
                  >
                    View progress report
                    <span className="sr-only"> for {habit.template.name}</span>
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
