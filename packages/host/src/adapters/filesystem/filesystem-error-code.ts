import { nodeErrorCode } from "../../effect/host-errors";

/** True when a Node.js API failed with the error code `code`, such as `ENOENT`. */
export const hasErrorCode = (cause: unknown, code: string): boolean =>
  nodeErrorCode(cause) === code;
