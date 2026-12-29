import {
  type ModelTarget,
  type RuntimeProfileEntry,
  type SubagentRun,
  resolveRuntimeProfileId,
  RUNTIME_DESCRIPTORS_BY_KIND,
  modelMentionLabel,
  splitModelMentionText,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { useMemo } from "react";
import { findRuntimeCatalogResource } from "../../queries/use-runtime-model-catalogs";
import { modelLabelWithProfile, useModelMentionCatalogs } from "../composer/model-mentions";
import type { SessionMentionScope } from "../composer/session-mentions";
import { displayDelegatedPrompt } from "../messages/delegated-prompt";
import { resolveModelTriggerSummary } from "../model-selection/model-picker-presentation";
import { useHostRuntimeProfiles } from "../session-contexts";
import { useSubagentModel } from "../readonly-transcript/use-subagent-model";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { deliveryProblemText, runDelivery, runOutcome, runWaiting } from "./subagent-run-details";

function describeModel(
  target: SubagentRun["model"],
  catalog: AgentModelCatalog | null,
  profiles: readonly RuntimeProfileEntry[],
) {
  const { runtimeKind } = target;
  const summary = resolveModelTriggerSummary({
    runtime: RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind],
    selection: target,
    catalog,
  });
  const name = [summary.profileLabel, summary.modelLabel].filter(Boolean).join(" / ");
  return {
    label: modelLabelWithProfile(target, name, profiles),
    description: modelMentionLabel(target),
    runtimeKind,
    runtimeLabel: RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label,
    effort: summary.effortLabel,
    speed: summary.nonStandardSpeedLabel,
  };
}

export type SubagentModel = ReturnType<typeof describeModel>;

export function useNativeModelPresentation(
  target: AgentSessionTranscriptTarget,
  catalog: AgentModelCatalog | null,
) {
  const { model, loading, error } = useSubagentModel(target);
  const profiles = useHostRuntimeProfiles(target.runnerId);
  if (!model) return { loading, error };
  const { runtimeKind, runtimeProfileId } = target;
  return {
    model: describeModel(
      {
        ...model,
        runtimeKind,
        runtimeProfileId: resolveRuntimeProfileId(runtimeKind, runtimeProfileId),
      },
      catalog,
      profiles,
    ),
  };
}

function runSections(run: SubagentRun) {
  const sections: { label: string; text: string; error?: boolean }[] = [];
  const waiting = runWaiting(run).join("\n");
  const outcome = runOutcome(run);
  const deliveryProblem = deliveryProblemText(run);
  if (waiting) sections.push({ label: "Waiting for", text: waiting });
  if (outcome)
    sections.push({ label: run.problem ? "Error" : "Result", text: outcome, error: !!run.problem });
  if (run.problem) sections.push({ label: "Next step", text: run.problem.correction });
  if (deliveryProblem) sections.push({ label: "Delivery issue", text: deliveryProblem });
  return sections;
}

/** Only open details need model names. A saved run can still name a disabled model. */
export function useRunPresentation(
  scope: SessionMentionScope | null,
  run: SubagentRun,
  fullPrompt?: string,
) {
  const prompt = fullPrompt ?? run.promptPreview ?? "";
  const parts = useMemo(
    () => splitModelMentionText(displayDelegatedPrompt(prompt, run.model)),
    [prompt, run.model],
  );
  const models = parts.flatMap((part) => (part.kind === "model" ? [part.target] : []));
  const { profiles, resources } = useModelMentionCatalogs(scope, [run.model, ...models]);
  function describe(target: ModelTarget) {
    const { runtimeKind, runtimeProfileId } = target;
    const catalog =
      resources && findRuntimeCatalogResource(resources, runtimeKind, runtimeProfileId)?.catalog;
    return describeModel(target, catalog ?? null, profiles);
  }
  return {
    sections: runSections(run),
    delivery: runDelivery(run),
    model: describe(run.model),
    prompt: prompt
      ? parts.map((part) => (part.kind === "model" ? { ...part, ...describe(part.target) } : part))
      : [],
    original: models.length ? fullPrompt : undefined,
  };
}
