import type { OpenCodeClient, V2Event } from "@opencode/client";
import type { RuntimeSessionScope, OpenCodeCreationSettings } from "@openducktor/contracts";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";

/** Private process connection. Never include authentication in public routes or records. */
export type OpenCodeRuntimeConnection = {
  runtimeId: string;
  endpoint: string;
  authentication: { type: "basic"; username: "opencode"; password: string };
  redact?: (text: string) => string;
};
type ClientFactory = (
  connection: OpenCodeRuntimeConnection,
  signal?: AbortSignal,
) => OpenCodeClient;
export type ReadOpencodeDirectory = <Value>(
  directory: string,
  read: () => Promise<Value>,
) => Promise<Value | null>;
export type OpencodeStreamEventLog = {
  externalSessionId: string;
  relevant: boolean;
  event: V2Event;
};
type OpencodeEventLogger = (entry: OpencodeStreamEventLog) => void;
export type OpencodeSdkAdapterOptions = {
  resolveCreationSettings: (scope: RuntimeSessionScope) => Promise<OpenCodeCreationSettings>;
  /** The tools and workspace access of a workflow role in the task workflow of the session task. */
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  createClient?: ClientFactory;
  logEvent?: OpencodeEventLogger;
};
