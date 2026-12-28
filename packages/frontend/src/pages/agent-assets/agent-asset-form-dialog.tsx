import type { AgentAssetTargets } from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { Loader2, Save } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { AgentAssetFormState } from "./agent-asset-form-model";
import {
  LevelChoice,
  LevelSummary,
  RuntimeSection,
  SkillInvocationChoice,
  TransportChoice,
} from "./agent-asset-form-choices";
import {
  DescriptionField,
  InstructionsField,
  McpFields,
  NameField,
  type SectionProps,
} from "./agent-asset-form-sections";
import { type FormPage, formPages, pageLabel, pageOfIssue } from "./agent-asset-form-pages";
import { FormSidebar } from "./agent-asset-form-sidebar";
import { KIND_LABELS } from "./agent-asset-labels";
import { RuntimeModelFields, useModelCatalogs } from "./agent-asset-model-fields";
import { RuntimePage } from "./agent-asset-runtime-page";
import { useAgentAssetForm } from "./use-agent-asset-form";

/** The common fields of the definition. */
function GeneralPage({ form }: SectionProps): ReactElement {
  const { kind, mode } = form.state;
  return (
    <>
      {mode === "edit" ? <LevelSummary form={form} /> : <LevelChoice form={form} />}
      <RuntimeSection form={form} />
      <NameField form={form} />
      {kind === "mcp_server" ? (
        <>
          <TransportChoice form={form} />
          <McpFields form={form} />
        </>
      ) : (
        <DescriptionField form={form} />
      )}
      {kind === "skill" ? <SkillInvocationChoice form={form} /> : null}
    </>
  );
}

function PageContent({ form, page }: SectionProps & { page: FormPage }): ReactElement {
  const modelResourceOf = useModelCatalogs(form);
  if (page === "general") return <GeneralPage form={form} />;
  if (page === "instructions") return <InstructionsField form={form} />;
  const section = form.meta.sections.find((item) => item.runtimes.includes(page));
  if (!section) return <GeneralPage form={form} />;
  const modelResource = modelResourceOf(page);
  return (
    <RuntimePage
      form={form}
      section={section}
      runtimeKind={page}
      modelResource={modelResource}
      model={
        form.state.kind === "subagent" ? (
          <RuntimeModelFields form={form} runtimeKind={page} modelResource={modelResource} />
        ) : undefined
      }
    />
  );
}

type AgentAssetFormDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  initialState: AgentAssetFormState;
  workspaceName: string | null;
  targets: AgentAssetTargets;
};

export function AgentAssetFormDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  initialState,
  workspaceName,
  targets,
}: AgentAssetFormDialogProps): ReactElement {
  const formId = useId();
  const form = useAgentAssetForm({
    initialState,
    targets,
    workspaceName,
    onClose: () => onOpenChange(false),
  });
  const kindLabel = KIND_LABELS[form.state.kind].noun;
  const { title, submitLabel } = form.meta.summary;

  const [selectedPage, setSelectedPage] = useState<FormPage>("general");
  const { hasInstructions, runtimes } = formPages(form);
  const page: FormPage =
    (selectedPage === "instructions" && hasInstructions) ||
    runtimes.some(({ runtimeKind }) => runtimeKind === selectedPage)
      ? selectedPage
      : "general";

  const submit = async () => {
    const [first] = await form.actions.save();
    if (first) setSelectedPage(pageOfIssue(first, form.state.runtimes));
  };
  const otherIssue = form.meta.issues.find(
    (issue) => pageOfIssue(issue, form.state.runtimes) !== page,
  );
  const elsewhere = otherIssue
    ? `${pageLabel(pageOfIssue(otherIssue, form.state.runtimes))}: ${otherIssue.message}`
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[85vh] max-h-[85vh] max-w-5xl flex-col overflow-clip p-0"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0 border-b border-border px-6 pt-6 pb-4 pr-14">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            OpenDucktor writes the {kindLabel} in the native format of each runtime that you pick.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0 flex-1 overflow-clip">
          <form
            id={formId}
            className="grid h-full min-h-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[minmax(13rem,max-content)_minmax(0,1fr)] md:grid-rows-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (!form.meta.isSaving) void submit();
            }}
          >
            <FormSidebar form={form} page={page} onPageChange={setSelectedPage} />
            <div className="flex min-h-0 min-w-0 flex-col overflow-y-auto px-6 pt-5 pb-8">
              <fieldset
                disabled={form.meta.isSaving}
                className="flex min-w-0 flex-1 flex-col gap-6"
              >
                <PageContent form={form} page={page} />
              </fieldset>
            </div>
          </form>
        </DialogBody>
        <DialogFooter className="mt-0 flex-row items-center gap-2 border-t border-border px-6 py-4">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <p
            role="alert"
            className="min-w-0 flex-1 text-right text-sm text-destructive dark:text-destructive-muted"
          >
            {form.meta.saveError ?? elsewhere}
          </p>
          <Button type="submit" form={formId} disabled={form.meta.isSaving}>
            {form.meta.isSaving ? (
              <Loader2 className="animate-spin" data-icon="inline-start" />
            ) : (
              <Save data-icon="inline-start" />
            )}
            {submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
