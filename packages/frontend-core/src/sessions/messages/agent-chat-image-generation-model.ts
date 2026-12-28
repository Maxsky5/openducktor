import type {
  AgentGeneratedImageReadInput,
  AgentImageGenerationPart,
  AgentSessionLiveRef,
  RuntimeDescriptor,
} from "@openducktor/contracts";
import type { GeneratedImageMetadataInput } from "../../queries/agent-generated-image-metadata";
import type { AgentImageGenerationMessageMeta } from "../../types/agent-orchestrator";

/** The status label of an image generation row. */
export const imageGenerationStatusLabel = (part: AgentImageGenerationPart): string => {
  switch (part.status) {
    case "running":
      return "Generating image…";
    case "completed":
      return "Image generated";
    case "failed":
      return part.failure?.kind === "usage_limit"
        ? "Image generation limit reached"
        : "Image generation failed";
    case "interrupted":
      return "Image generation interrupted";
    case "incomplete":
      return "Image generation outcome unknown";
  }
};

export const IMAGE_GENERATION_INTERRUPTED_TEXT =
  "The turn stopped before the runtime confirmed an image result.";
export const IMAGE_GENERATION_MISSING_SESSION_TEXT =
  "Preview unavailable: the session reference is missing. Reopen the session.";
const IMAGE_GENERATION_UNSUPPORTED_TEXT = "This runtime does not support image previews.";

export const imageGenerationIncompleteText = (part: AgentImageGenerationPart): string =>
  part.incompleteReason === "runtime_failure"
    ? "The turn failed before the runtime confirmed an image result."
    : "The runtime did not confirm an image result. Check the session in the runtime.";

/** The failure reason and the next steps of a failed image generation. */
export type ImageGenerationFailureText = { message: string; nextSteps: string[] };

export const imageGenerationFailureText = (
  failure: AgentImageGenerationPart["failure"],
  formatResetTime: (epochSeconds: number) => string,
): ImageGenerationFailureText => {
  const resetSeconds = failure?.resetsAtEpochSeconds;
  const nextSteps: string[] = [];
  if (failure?.kind !== "usage_limit") {
    nextSteps.push("Ask the agent to explain this failure before trying again.");
  }
  if (resetSeconds !== undefined) {
    nextSteps.push(`Wait until ${formatResetTime(resetSeconds)} before requesting another image.`);
  }
  if (failure?.kind === "usage_limit" && resetSeconds === undefined) {
    nextSteps.push(
      "Check image-generation usage limits in the runtime before requesting another image.",
    );
  }
  return {
    message:
      failure?.message ||
      "The runtime could not generate this image. It did not provide a failure reason.",
    nextSteps,
  };
};

/** The read that shows a completed generated image. */
export type GeneratedImagePreviewPlan =
  | { kind: "unsupported"; message: string }
  | { kind: "unavailable"; message: string }
  /** The runtime saved the image file. Its metadata names the revision to read. */
  | { kind: "metadata"; input: GeneratedImageMetadataInput }
  | { kind: "revision"; input: AgentGeneratedImageReadInput };

export const resolveGeneratedImagePreviewPlan = (
  part: AgentImageGenerationMessageMeta,
  activeSessionRef: AgentSessionLiveRef | null,
  runtimes: readonly RuntimeDescriptor[],
): GeneratedImagePreviewPlan => {
  const sessionRef = part.sourceSession ?? activeSessionRef;
  if (!sessionRef) return { kind: "unavailable", message: IMAGE_GENERATION_MISSING_SESSION_TEXT };
  const supportsImageGeneration =
    runtimes.find((runtime) => runtime.kind === sessionRef.runtimeKind)?.capabilities
      .optionalSurfaces.supportsImageGeneration === true;
  if (!supportsImageGeneration) {
    return { kind: "unsupported", message: IMAGE_GENERATION_UNSUPPORTED_TEXT };
  }
  const image: GeneratedImageMetadataInput = {
    runnerId: sessionRef.runnerId,
    ref: sessionRef,
    itemId: part.itemId,
  };
  if (part.turnId !== undefined) image.turnId = part.turnId;
  if (part.output) return { kind: "revision", input: { ...image, revision: part.output.revision } };
  if (part.savedPath !== undefined && !part.previewUnavailableReason) {
    return { kind: "metadata", input: image };
  }
  return {
    kind: "unavailable",
    message:
      part.previewUnavailableReason ??
      "Preview unavailable: the runtime did not report image output. Check the session in the runtime.",
  };
};

const GENERATED_IMAGE_DEFAULT_ALT = "Generated image";

export const generatedImageAlt = (part: AgentImageGenerationPart): string =>
  part.revisedPrompt || GENERATED_IMAGE_DEFAULT_ALT;
