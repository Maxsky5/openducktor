import {
  applyRepoAgentDefaultField,
  ensureDraftAgentDefault,
} from "@/components/features/repository/model-defaults/model-defaults-model";
import type {
  RepoAgentDefaultDraft,
  ModelDefaultDraft,
} from "@openducktor/frontend-core/lib/repo-agent-defaults";
import type { RepoAgentDefaultInput } from "@/types/state-slices";

export const updateRepoDefaultModel = (
  defaultModel: RepoAgentDefaultDraft | null | undefined,
  field: keyof RepoAgentDefaultInput,
  value: string,
): ModelDefaultDraft | null => {
  const draft = ensureDraftAgentDefault(defaultModel);
  const runtimeKind = draft.runtimeKind;
  if (!runtimeKind) {
    return null;
  }
  return applyRepoAgentDefaultField({ ...draft, runtimeKind }, field, value);
};
