import type {
  AgentAssetOptionValue,
  AgentAssetField,
  AgentAssetIssue,
  AgentAssetLevel,
  AgentAssetMcpTransport,
  AgentAssetModelChoice,
  AgentAssetSkillInvocation,
  RuntimeKind,
} from "@openducktor/contracts";
import type { AgentAssetTargets } from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useMutation } from "@tanstack/react-query";
import { useSharedValue } from "@openducktor/frontend-core/lib/use-shared-value";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  addArgument,
  addSecret,
  type AgentAssetFormState,
  localNameIssue,
  removeArgument,
  removeSecret,
  type SecretField,
  type SecretList,
  setArgument,
  toSaveInput,
  updateSecret,
} from "./agent-asset-form-model";
import {
  nativeSections,
  placementBlockers,
  runtimeChoice,
  sharedNewFiles,
  saveSummary,
  setLevel,
  setModel,
  setSectionOption,
  setSectionText,
  toggleRuntime,
} from "./agent-asset-form-targets";
import { AFTER_CHANGE_NOTICE, KIND_LABELS, runtimeList } from "./agent-asset-labels";
import { useAgentAssetScope } from "./agent-asset-scope";

export type AgentAssetTextField = "name" | "description" | "command" | "url" | "instructions";

export const useAgentAssetForm = ({
  initialState,
  targets,
  workspaceName,
  onClose,
}: {
  initialState: AgentAssetFormState;
  targets: AgentAssetTargets;
  workspaceName: string | null;
  onClose: () => void;
}) => {
  const { actions } = useAgentAssetScope();
  const [state, setState] = useState(initialState);
  const [issues, setIssues] = useState<readonly AgentAssetIssue[]>([]);
  const saving = useMutation({
    mutationFn: actions.save,
    onSettled: (_result, _error, input) => actions.invalidateReads(input.draft.kind),
  });
  const [attempted, setAttempted] = useState(false);
  const nameIssue = localNameIssue(state);
  const blocked = state.runtimes.filter(
    (runtimeKind) => placementBlockers(state, runtimeKind, targets).length > 0,
  );
  const kindLabel = KIND_LABELS[state.kind].one;
  // The form checks the name and the runtimes before the host does. It shows a missing name only
  // after a save, and a wrong name as soon as the user types one.
  const checks: AgentAssetIssue[] = [
    ...(nameIssue ? [{ runtimeKind: null, field: "name" as const, message: nameIssue }] : []),
    ...(state.runtimes.length === 0
      ? [{ runtimeKind: null, field: "runtimes" as const, message: "Pick at least one runtime." }]
      : []),
    ...(blocked.length > 0
      ? [
          {
            runtimeKind: null,
            field: "runtimes" as const,
            message: `${runtimeList(blocked)} cannot get a new copy, because another runtime already reads each of its folders. Uncheck ${runtimeList(blocked)}.`,
          },
        ]
      : []),
  ];
  const localIssues = attempted
    ? checks
    : checks.filter((issue) => issue.field === "name" && state.name.trim() !== "");
  const allIssues = [...localIssues, ...issues];

  // The actions change the state through functions of the current state, so they stay the same
  // object, and a memoized row does not render again when another field changes.
  const stableActions = useMemo(
    () => ({
      setLevel: (level: AgentAssetLevel) =>
        setState((current) => setLevel(current, level, targets)),
      toggleRuntime: (runtimeKind: RuntimeKind, checked: boolean) =>
        setState((current) => toggleRuntime(current, runtimeKind, checked, targets)),
      setText: (field: AgentAssetTextField, value: string) =>
        setState((current) => ({ ...current, [field]: value })),
      setTransport: (transport: AgentAssetMcpTransport) =>
        setState((current) => ({ ...current, transport })),
      addArgument: () => setState(addArgument),
      setArgument: (id: string, value: string) =>
        setState((current) => setArgument(current, id, value)),
      removeArgument: (id: string) => setState((current) => removeArgument(current, id)),
      addSecret: (list: SecretList) => setState((current) => addSecret(current, list)),
      updateSecret: (
        list: SecretList,
        id: string,
        change: Partial<Pick<SecretField, "key" | "value">>,
      ) => setState((current) => updateSecret(current, list, id, change)),
      removeSecret: (list: SecretList, id: string) =>
        setState((current) => removeSecret(current, list, id)),
      setInvocation: (invocation: AgentAssetSkillInvocation) =>
        setState((current) => ({ ...current, invocation })),
      setModel: (runtimeKind: RuntimeKind, choice: AgentAssetModelChoice) =>
        setState((current) => setModel(current, runtimeKind, choice)),
      setOption: (
        runtimes: readonly RuntimeKind[],
        key: string,
        value: AgentAssetOptionValue | undefined,
      ) => setState((current) => setSectionOption(current, runtimes, key, value)),
      setSectionText: (runtimes: readonly RuntimeKind[], text: string) =>
        setState((current) => setSectionText(current, runtimes, text)),
    }),
    [targets],
  );
  // The sections keep their objects while their content stays the same, so a page renders again
  // only for a change of its own file.
  const sections = useSharedValue(useMemo(() => nativeSections(state, targets), [state, targets]));

  /** Saves the form, and gives the issues that stop the save. */
  const save = async (): Promise<readonly AgentAssetIssue[]> => {
    if (checks.length > 0) {
      setAttempted(true);
      return checks;
    }
    try {
      const result = await saving.mutateAsync(toSaveInput(state, sections));
      if (result.status === "rejected") {
        setIssues(result.issues);
        return result.issues;
      }
      const failures = result.results.flatMap((item) => (item.outcome === "failed" ? [item] : []));
      if (failures.length === 0) {
        toast.success(
          state.mode === "edit" ? `Saved ${state.name.trim()}` : `Created ${state.name.trim()}`,
          { description: AFTER_CHANGE_NOTICE },
        );
      } else {
        toast.error(`${kindLabel} not saved for every runtime`, {
          description: failures
            .map((failure) => `${runtimeList(failure.runtimeKinds)}: ${failure.message}`)
            .join(" "),
        });
      }
      onClose();
    } catch {
      // The mutation keeps the error, and the footer shows it.
    }
    return [];
  };

  return {
    state,
    actions: { ...stableActions, save },
    meta: {
      targets,
      workspaceName,
      summary: saveSummary(state, initialState.name),
      sections,
      runtimeChoice: (runtimeKind: RuntimeKind) => runtimeChoice(state, runtimeKind, targets),
      sharedNewFiles: sharedNewFiles(state, targets),
      saveError: saving.error ? errorMessage(saving.error) : null,
      isSaving: saving.isPending,
      issues: allIssues,
      issuesFor: (field: AgentAssetField) => allIssues.filter((issue) => issue.field === field),
    },
  };
};

export type AgentAssetFormController = ReturnType<typeof useAgentAssetForm>;
