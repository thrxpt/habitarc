import { useId } from "react";

import type { HabitHistory } from "../entries";

const formatStreak = (days: number | null) => {
  if (days === null) {
    return "Not applicable";
  }
  return `${days.toLocaleString("en-US")} ${days === 1 ? "day" : "days"}`;
};

export const LifetimeStreaks = ({
  streaks,
  loading = false,
}: {
  streaks: HabitHistory["streaks"];
  loading?: boolean;
}) => {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      aria-busy={loading}
      className="mb-6 rounded-lg border p-4"
    >
      <h2 id={headingId} className="text-lg font-semibold">
        Lifetime Streaks
      </h2>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-3" aria-live="polite">
        <div>
          <dt className="text-muted-foreground text-sm">Current Streak</dt>
          <dd className="font-medium">{formatStreak(streaks.current)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground text-sm">Longest Streak</dt>
          <dd className="font-medium">{formatStreak(streaks.longest)}</dd>
        </div>
      </dl>
    </section>
  );
};
