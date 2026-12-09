import { createFileRoute, Link, useRouter } from "@tanstack/react-router";

import { authClient } from "../auth-client";
import { AccountShell } from "../components/account-shell";
import { PageHeading } from "../components/page-heading";
import { ReportPanel } from "../components/report-panel";
import { isReportDays, REPORT_PERIODS } from "../entries";
import type { ReportDays } from "../entries";
import { getReport } from "../server/functions";
import {
  getNavigationElapsedTime,
  useAccountDateRefresh,
} from "../use-account-date-refresh";

const ReportUnavailable = () => (
  <main className="compact:px-6 compact:py-10 mx-auto max-w-[1240px] px-12 py-16">
    <PageHeading>Report unavailable</PageHeading>
    <Link to="/" className="inline-flex min-h-6 items-center py-0.5 underline">
      Back to workspace
    </Link>
  </main>
);

const ReportPage = () => {
  const { result, rolloverAt } = Route.useLoaderData();
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  useAccountDateRefresh(rolloverAt);

  if (
    result === null ||
    (!isPending && session?.user.id !== result.viewer.id)
  ) {
    return <ReportUnavailable />;
  }
  const { report, viewer } = result;

  return (
    <AccountShell
      signedIn
      onSignedOut={async () => {
        await router.navigate({ to: "/", replace: true });
      }}
    >
      <nav
        aria-label="Report navigation"
        className="mb-6 flex flex-wrap gap-x-4 gap-y-2 text-sm"
      >
        <Link
          to="/"
          className="inline-flex min-h-6 items-center py-0.5 underline"
        >
          Back to workspace
        </Link>
        <Link
          to="/"
          hash="today-heading"
          className="inline-flex min-h-6 items-center py-0.5 underline"
        >
          View today
        </Link>
        <Link
          to="/habits/$habitId/history"
          params={{ habitId: report.habit.id }}
          className="inline-flex min-h-6 items-center py-0.5 underline"
        >
          View history
        </Link>
      </nav>
      <PageHeading className="[overflow-wrap:anywhere]">
        {report.habit.template.name} progress report
      </PageHeading>
      <p className="text-muted-foreground mb-2 text-sm">
        Signed in as {viewer.name}
      </p>
      <ReportPanel
        key={`${report.habit.id}:${report.windowDays}`}
        report={report}
      />
    </AccountShell>
  );
};

export const Route = createFileRoute("/reports")({
  head: () => ({ meta: [{ title: "Progress reports · Habitarc" }] }),
  validateSearch: ({
    habitId,
    days,
  }: Record<string, unknown>): {
    habitId?: string;
    days?: ReportDays;
  } => ({
    habitId: typeof habitId === "string" ? habitId : undefined,
    days: isReportDays(days) ? days : undefined,
  }),
  loaderDeps: ({ search }) => search,
  loader: {
    staleReloadMode: "blocking",
    handler: async ({ deps }) => {
      const startedAt = getNavigationElapsedTime();
      const result = await getReport({
        data: {
          habitId: deps.habitId,
          windowDays: deps.days ?? REPORT_PERIODS[0],
        },
      });
      return {
        result,
        rolloverAt:
          result === null ? null : startedAt + result.report.refreshInMs,
      };
    },
  },
  component: ReportPage,
  errorComponent: ReportUnavailable,
});
