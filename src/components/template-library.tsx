import { cn } from "cn";
import { useId, useState } from "react";

import { Alert, AlertDescription } from "#components/ui/alert.tsx";
import { Button } from "#components/ui/button.tsx";

import type {
  HabitCreationResponse,
  HabitDraft,
  HabitWorkspace,
} from "../habits";
import type { Role } from "../identity";
import { formatTemplateRange } from "../templates";
import type { ActivityTemplate } from "../templates";
import { HabitCreateForm } from "./habit-create-form";

interface TemplateLibraryProps {
  habitWorkspace?: HabitWorkspace;
  onCreateHabit?: (draft: HabitDraft) => Promise<HabitCreationResponse>;
  role: Role;
  templates: ActivityTemplate[];
  hasMore?: boolean;
  loadingMore?: boolean;
  loadMoreError?: string;
  onLoadMore?: () => Promise<void> | void;
}

const TemplateSummary = ({
  template,
  range,
  asHeading,
}: {
  template: ActivityTemplate;
  range: string;
  asHeading: boolean;
}) => (
  <>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      {asHeading ? (
        <h3 className="text-lg font-[650]">{template.name}</h3>
      ) : (
        <span className="text-lg font-[650]">{template.name}</span>
      )}
      <span className="text-muted-foreground text-sm">{range}</span>
    </div>
    {template.description.length > 0 && (
      <p className="text-muted-foreground mt-2 max-w-prose leading-[1.6]">
        {template.description}
      </p>
    )}
  </>
);

export const TemplateLibrary = ({
  habitWorkspace,
  onCreateHabit,
  role,
  templates,
  hasMore = false,
  loadingMore = false,
  loadMoreError = "",
  onLoadMore,
}: TemplateLibraryProps) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedPanelId = useId();
  const isParticipant = role === "participant";

  return (
    <section
      className="mt-12 max-w-2xl"
      aria-labelledby="template-library-heading"
    >
      <h2
        id="template-library-heading"
        className="mb-3 text-[23px] leading-[1.3] font-[650]"
      >
        {isParticipant
          ? "Activity Template library"
          : "Published Activity Templates"}
      </h2>
      {templates.length === 0 ? (
        <p className="text-muted-foreground leading-[1.65]">
          {isParticipant
            ? "No Activity Templates are available yet."
            : "No Activity Templates published yet."}
        </p>
      ) : (
        <ul className="divide-y border-y">
          {templates.map((template) => {
            const isSelected = isParticipant && template.id === selectedId;
            const range = formatTemplateRange(template);
            return (
              <li key={template.id} className="py-4">
                {isParticipant ? (
                  <button
                    type="button"
                    aria-expanded={isSelected}
                    aria-controls={isSelected ? selectedPanelId : undefined}
                    onClick={() => {
                      setSelectedId((previous) =>
                        previous === template.id ? null : template.id
                      );
                    }}
                    className={cn(
                      "hover:bg-muted/50 focus-visible:ring-ring/50 w-full rounded-lg border px-4 py-4 text-left transition-colors outline-none focus-visible:ring-3",
                      isSelected
                        ? "border-primary bg-primary/5"
                        : "border-border bg-card"
                    )}
                  >
                    <TemplateSummary
                      template={template}
                      range={range}
                      asHeading={false}
                    />
                    <p className="text-muted-foreground mt-2 text-sm">
                      {isSelected
                        ? `Selected (${range})`
                        : `Select to inspect (${template.unit})`}
                    </p>
                  </button>
                ) : (
                  <div className="py-1">
                    <TemplateSummary
                      template={template}
                      range={range}
                      asHeading
                    />
                  </div>
                )}
                {isSelected && (
                  <div id={selectedPanelId} className="px-4">
                    {habitWorkspace ? (
                      <HabitCreateForm
                        template={template}
                        accountDate={habitWorkspace.accountDate}
                        timezone={habitWorkspace.timezone}
                        existingHabit={habitWorkspace.items.find(
                          (item) =>
                            item.template.id === template.id &&
                            (item.archivedFrom === null ||
                              item.archivedFrom > habitWorkspace.accountDate)
                        )}
                        onCreateHabit={onCreateHabit}
                      />
                    ) : (
                      <p className="text-muted-foreground mt-4 text-sm leading-[1.6]">
                        Selected Activity Template: {template.name} ({range}
                        ).
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {loadMoreError.length > 0 && (
        <Alert variant="destructive" className="mt-4">
          <AlertDescription>{loadMoreError}</AlertDescription>
        </Alert>
      )}
      {hasMore && onLoadMore !== undefined && (
        <div className="mt-4">
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={loadingMore}
            onClick={() => {
              void onLoadMore();
            }}
          >
            {loadingMore
              ? "Loading more Activity Templates…"
              : "Load more Activity Templates"}
          </Button>
        </div>
      )}
    </section>
  );
};
