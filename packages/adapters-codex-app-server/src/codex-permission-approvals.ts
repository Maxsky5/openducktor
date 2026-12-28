import type { AgentApprovalMutation } from "@openducktor/core";
import type { CodexServerRequestRecord } from "./types";

type CodexPermissionRequest = Extract<
  CodexServerRequestRecord,
  { method: "item/permissions/requestApproval" }
>;

type CodexFileSystemPermissions = CodexPermissionRequest["params"]["permissions"]["fileSystem"];

export const grantsFileWrite = (fileSystem: CodexFileSystemPermissions | undefined): boolean =>
  Boolean(
    fileSystem?.write?.length || fileSystem?.entries?.some((entry) => entry.access === "write"),
  );

export const classifyCodexPermissionRequestMutation = (
  request: CodexPermissionRequest,
): AgentApprovalMutation =>
  grantsFileWrite(request.params.permissions.fileSystem) ? "mutating" : "unknown";
