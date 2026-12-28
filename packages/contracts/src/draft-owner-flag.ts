import { z } from "zod";

/**
 * The owner is the draft of a new Workspace Session, whose reserved session ID has no saved record
 * yet. The host must have `REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY`.
 */
export const draftOwnerFlagSchema = z.literal(true).optional();

/** The issue of a draft flag on an owner that is not a Workspace Session. */
export const DRAFT_OWNER_ISSUE = {
  path: ["draft"],
  message: "Only a Workspace Session can be a draft.",
};
