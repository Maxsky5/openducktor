import { createHash } from "node:crypto";

/** The digest of the handoff context prefix. The server and the runner read receipts with it. */
export const digestHandoffPrefix = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
