import type { RuntimeKind } from "@openducktor/contracts";
import { ScrollText, SlidersHorizontal } from "lucide-react";
import { type ReactElement, type ReactNode, useId } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import type { SectionProps } from "./agent-asset-form-sections";
import { type FormPage, formPages, pageHasIssues, pageLabel } from "./agent-asset-form-pages";
import type { NativeSection } from "./agent-asset-form-targets";
import { runtimeLabel } from "./agent-asset-labels";
import { useSetOptionCount } from "./agent-asset-runtime-page";

function PageButton({
  active,
  invalid,
  icon,
  label,
  count,
  onSelect,
}: {
  active: boolean;
  invalid: boolean;
  icon: ReactNode;
  label: string;
  count?: number;
  onSelect: () => void;
}): ReactElement {
  return (
    <Button
      type="button"
      variant={active ? "accent" : "ghost"}
      aria-current={active ? "page" : undefined}
      // The OpenCode mark cuts its ring out in the background colour, so it takes the pill colour.
      className="w-full shrink-0 justify-between px-3 aria-[current=page]:[--background:var(--sidebar-accent)]"
      onClick={onSelect}
    >
      <span className="inline-flex min-w-0 items-center gap-2">
        <span className="relative shrink-0">
          {icon}
          {invalid ? (
            <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-destructive">
              <span className="sr-only">Has an error</span>
            </span>
          ) : null}
        </span>
        <span className="truncate">{label}</span>
      </span>
      {count ? (
        <span className="text-xs font-normal tabular-nums text-muted-foreground">{count}</span>
      ) : null}
    </Button>
  );
}

function RuntimePageButton({
  form,
  section,
  runtimeKind,
  active,
  onSelect,
}: SectionProps & {
  section: NativeSection;
  runtimeKind: RuntimeKind;
  active: boolean;
  onSelect: () => void;
}): ReactElement {
  const count = useSetOptionCount({ form, section, runtimeKind });
  return (
    <PageButton
      active={active}
      invalid={pageHasIssues(form, runtimeKind)}
      icon={<AgentRuntimeIcon runtimeKind={runtimeKind} className="size-4" />}
      label={runtimeLabel(runtimeKind)}
      count={count}
      onSelect={onSelect}
    />
  );
}

/** The pages of the form: a column of buttons, or a select on a narrow screen. */
export function FormSidebar({
  form,
  page,
  onPageChange,
}: SectionProps & { page: FormPage; onPageChange: (page: FormPage) => void }): ReactElement {
  const labelId = useId();
  const { hasInstructions, runtimes } = formPages(form);
  const pages: Array<{ value: FormPage; label: string }> = [
    "general" as const,
    ...(hasInstructions ? ["instructions" as const] : []),
    ...runtimes.map(({ runtimeKind }) => runtimeKind),
  ].map((value) => ({ value, label: pageLabel(value) }));
  return (
    <aside
      aria-label="Form pages"
      className="min-h-0 min-w-0 overflow-y-auto border-b border-border bg-muted/50 p-3 md:border-b-0 md:border-r"
    >
      <div className="md:hidden">
        <Label id={labelId} className="sr-only">
          Form page
        </Label>
        <Combobox
          value={page}
          searchable={false}
          triggerAriaLabelledBy={labelId}
          triggerClassName="w-full"
          options={pages.map((entry) => ({
            value: entry.value,
            label: pageHasIssues(form, entry.value)
              ? `${entry.label} · Needs attention`
              : entry.label,
          }))}
          onValueChange={(value) => {
            const entry = pages.find((item) => item.value === value);
            if (entry) onPageChange(entry.value);
          }}
        />
      </div>
      <nav className="hidden flex-col gap-1 md:flex">
        <PageButton
          active={page === "general"}
          invalid={pageHasIssues(form, "general")}
          icon={<SlidersHorizontal className="size-4" />}
          label="General"
          onSelect={() => onPageChange("general")}
        />
        {hasInstructions ? (
          <PageButton
            active={page === "instructions"}
            invalid={pageHasIssues(form, "instructions")}
            icon={<ScrollText className="size-4" />}
            label="Instructions"
            onSelect={() => onPageChange("instructions")}
          />
        ) : null}
        {runtimes.length > 0 ? (
          <span className="px-3 pt-4 pb-1 text-xs font-medium text-muted-foreground">
            Runtime options
          </span>
        ) : null}
        {runtimes.map(({ runtimeKind, section }) => (
          <RuntimePageButton
            key={runtimeKind}
            form={form}
            section={section}
            runtimeKind={runtimeKind}
            active={page === runtimeKind}
            onSelect={() => onPageChange(runtimeKind)}
          />
        ))}
      </nav>
    </aside>
  );
}
