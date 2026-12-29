import type { RuntimeDescriptor, RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import type { AgentModelCatalog, AgentModelDescriptor } from "@openducktor/core";
import {
  findRuntimeCatalogResource,
  type RuntimeModelCatalogQueryResource,
} from "../../queries/use-runtime-model-catalogs";

export type RecommendedDefaultModelSelection = {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  providerId: string;
  modelId: string;
  variant: string;
  profileId: string;
};

const PRIORITY_RUNTIMES: readonly RuntimeKind[] = ["claude", "codex", "antigravity"];
const PREFERRED_EFFORT = "high";

const parseNumericParts = (raw: string): number[] =>
  raw
    .split(/[.-]/)
    .map((part) => Number.parseInt(part, 10))
    .filter((value) => Number.isFinite(value));

const compareVersionTuples = (left: readonly number[], right: readonly number[]): number => {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
};

const extractDateStamp = (text: string): number => {
  const match = text.match(/(?:^|[-_\s])(20\d{6})(?:$|[-_\s])/);
  return match ? Number.parseInt(match[1]!, 10) : 0;
};

const extractVersionAfter = (text: string, pattern: RegExp): number[] => {
  const match = text.match(pattern);
  if (!match?.[1]) return [];
  return parseNumericParts(match[1]);
};

const hasAlias = (model: AgentModelDescriptor, alias: string): boolean =>
  model.aliases?.some((candidate) => candidate.toLowerCase() === alias) ?? false;

const supportsPreferredEffort = (model: AgentModelDescriptor): boolean =>
  model.variants.includes(PREFERRED_EFFORT);

const pickBestCandidate = <T extends AgentModelDescriptor>(
  candidates: readonly T[],
  compare: (left: T, right: T) => number,
): T | null => {
  let best: T | null = null;
  for (const candidate of candidates) {
    if (!best || compare(candidate, best) > 0) {
      best = candidate;
    }
  }
  return best;
};

const matchesModel = (model: AgentModelDescriptor, pattern: RegExp): boolean =>
  pattern.test(model.modelId) || pattern.test(model.modelName);

const extractVersion = (model: AgentModelDescriptor, pattern: RegExp): number[] => {
  const idVersion = extractVersionAfter(model.modelId, pattern);
  return idVersion.length > 0 ? idVersion : extractVersionAfter(model.modelName, pattern);
};

const SUB_VARIANT_PATTERN = /(?:^|[-_\s])(mini|nano|spark|lite)(?:$|[-_\s])/i;

const isFullModel = (model: AgentModelDescriptor): boolean =>
  !matchesModel(model, SUB_VARIANT_PATTERN);

// Match major.minor right after "opus" and ignore 8-digit release dates like 20260601.
const OPUS_VERSION_PATTERN = /\bopus[-_\s]+(\d{1,3}(?:[.-]\d{1,3}(?!\d))?)(?!\d)/i;

const pickLatestClaudeOpus = (catalog: AgentModelCatalog): AgentModelDescriptor | null => {
  const candidates = catalog.models.filter(
    (model) => hasAlias(model, "opus") || matchesModel(model, /\bopus\b/i),
  );
  return pickBestCandidate(candidates, (left, right) => {
    const versionDiff = compareVersionTuples(
      extractVersion(left, OPUS_VERSION_PATTERN),
      extractVersion(right, OPUS_VERSION_PATTERN),
    );
    if (versionDiff !== 0) return versionDiff;
    const aliasDiff = Number(hasAlias(left, "opus")) - Number(hasAlias(right, "opus"));
    if (aliasDiff !== 0) return aliasDiff;
    const effortDiff =
      Number(supportsPreferredEffort(left)) - Number(supportsPreferredEffort(right));
    if (effortDiff !== 0) return effortDiff;
    return extractDateStamp(left.modelId) - extractDateStamp(right.modelId);
  });
};

const GPT_SOL_PATTERN = /\bgpt[-_\s]*(\d{1,3}(?:[.-]\d{1,3}(?!\d))*)[-_\s]*sol(?=$|[-_\s])/i;

const pickLatestCodexGptSol = (catalog: AgentModelCatalog): AgentModelDescriptor | null => {
  const candidates = catalog.models.filter((model) => matchesModel(model, GPT_SOL_PATTERN));
  return pickBestCandidate(candidates, (left, right) => {
    const baseDiff = Number(isFullModel(left)) - Number(isFullModel(right));
    if (baseDiff !== 0) return baseDiff;
    const versionDiff = compareVersionTuples(
      extractVersion(left, GPT_SOL_PATTERN),
      extractVersion(right, GPT_SOL_PATTERN),
    );
    if (versionDiff !== 0) return versionDiff;
    return Number(supportsPreferredEffort(left)) - Number(supportsPreferredEffort(right));
  });
};

const GEMINI_NEON_PATTERN = /\bgemini\b.*\bneon\b/i;
const GEMINI_FLASH_PATTERN = /\bgemini\b.*\bflash\b/i;
const GEMINI_VERSION_PATTERN = /\bgemini[-_\s]*(\d{1,3}(?:[.-]\d{1,3}(?!\d))*)(?!\d)/i;

const compareGemini = (left: AgentModelDescriptor, right: AgentModelDescriptor): number => {
  const versionDiff = compareVersionTuples(
    extractVersion(left, GEMINI_VERSION_PATTERN),
    extractVersion(right, GEMINI_VERSION_PATTERN),
  );
  if (versionDiff !== 0) return versionDiff;
  const effortDiff = Number(supportsPreferredEffort(left)) - Number(supportsPreferredEffort(right));
  if (effortDiff !== 0) return effortDiff;
  return Number(left.variants.length > 0) - Number(right.variants.length > 0);
};

const pickAntigravityRecommendedModel = (
  catalog: AgentModelCatalog,
): AgentModelDescriptor | null => {
  const neonCandidates = catalog.models.filter((model) => matchesModel(model, GEMINI_NEON_PATTERN));
  if (neonCandidates.length > 0) return pickBestCandidate(neonCandidates, compareGemini);
  const flashCandidates = catalog.models.filter((model) =>
    matchesModel(model, GEMINI_FLASH_PATTERN),
  );
  return pickBestCandidate(
    flashCandidates,
    (left, right) =>
      Number(isFullModel(left)) - Number(isFullModel(right)) || compareGemini(left, right),
  );
};

const pickRecommendedModelForRuntime = (
  runtimeKind: RuntimeKind,
  catalog: AgentModelCatalog,
): AgentModelDescriptor | null => {
  if (runtimeKind === "claude") return pickLatestClaudeOpus(catalog);
  if (runtimeKind === "codex") return pickLatestCodexGptSol(catalog);
  if (runtimeKind === "antigravity") return pickAntigravityRecommendedModel(catalog);
  return null;
};

/**
 * Resolves the recommended workspace default model from enabled runtimes in priority order:
 * 1. Claude: latest Opus in `high` effort.
 * 2. Codex: latest GPT X Sol in `high` effort.
 * 3. Antigravity: Gemini Neon in `high` effort, falling back to latest Gemini Flash in `high` effort.
 *
 * Waits (returns `null`) while a higher-priority enabled runtime is still loading its catalog so
 * the UI does not flash a lower-priority proposal before the preferred runtime finishes loading.
 */
export const resolveRecommendedDefaultModel = ({
  runtimeDefinitions,
  catalogResources,
}: {
  runtimeDefinitions: readonly RuntimeDescriptor[];
  catalogResources: readonly RuntimeModelCatalogQueryResource[];
}): RecommendedDefaultModelSelection | null => {
  const descriptorsByKind = new Map(
    runtimeDefinitions.map((descriptor) => [descriptor.kind, descriptor]),
  );

  for (const runtimeKind of PRIORITY_RUNTIMES) {
    const descriptor = descriptorsByKind.get(runtimeKind);
    if (!descriptor) continue;
    const resource = findRuntimeCatalogResource(catalogResources, runtimeKind);
    if (!resource || !resource.isEnabled) continue;
    if (resource.isLoading && !resource.catalog) return null;
    if (!resource.catalog) continue;

    const model = pickRecommendedModelForRuntime(runtimeKind, resource.catalog);
    if (!model) continue;

    const variant = supportsPreferredEffort(model) ? PREFERRED_EFFORT : (model.variants[0] ?? "");
    const recommended: RecommendedDefaultModelSelection = {
      runtimeKind,
      providerId: model.providerId,
      modelId: model.modelId,
      variant,
      profileId: "",
    };
    if (resource.runtimeProfileId !== runtimeKind) {
      recommended.runtimeProfileId = resource.runtimeProfileId;
    }
    return recommended;
  }
  return null;
};
