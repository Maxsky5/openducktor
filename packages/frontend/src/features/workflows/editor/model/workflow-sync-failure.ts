import {
  workflowDraftStaleDetailsSchema,
  workflowNotFoundDetailsSchema,
} from "@openducktor/contracts";
import { HostInvokeError } from "@openducktor/host-client";

/**
 * Why the host refused a draft read or save that the editor acts on: the host has a newer draft
 * than the editor read, or the workflow is no longer at its ID. Null for any other failure.
 */
export const workflowSyncFailureOf = (cause: unknown): "stale" | "missing" | null => {
  if (!(cause instanceof HostInvokeError) || cause.details === null) return null;
  if (workflowDraftStaleDetailsSchema.safeParse(cause.details).success) return "stale";
  if (workflowNotFoundDetailsSchema.safeParse(cause.details).success) return "missing";
  return null;
};
