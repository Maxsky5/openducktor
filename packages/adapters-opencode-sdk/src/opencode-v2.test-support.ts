import { OpenCode, type OpenCodeClient, type SessionInfo, type V2Event } from "@opencode/client";
import type { AgentSessionScope, OpenCodeCreationSettings } from "@openducktor/contracts";
import { z, type JSONType } from "zod";
import { OpencodeSdkAdapter } from "./opencode-sdk-adapter";
import { projectMessages } from "./opencode-message-projection";
import type { OpenCodeRuntimeConnection } from "./types";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import { specPlanBuildWorkflow } from "@openducktor/workflows";

/** The role policy of the built-in task workflow. */
export const testWorkflowRolePolicy: WorkflowRolePolicyResolver = ({ role }) => {
  const workflowRole = specPlanBuildWorkflow.role(role);
  return { tools: workflowRole.tools, readOnly: workflowRole.workspaceAccess === "read" };
};

export const connection: OpenCodeRuntimeConnection = {
  runtimeId: "runtime-1",
  endpoint: "http://127.0.0.1:4096",
  authentication: { type: "basic", username: "opencode", password: "test-private-password" },
};
const RUNNER_ID = "00000000-0000-4000-8000-000000000001";
export const ref = {
  runnerId: RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo",
  externalSessionId: "ses_saved",
};
export const model = { providerID: "test", id: "test-model" };
export const session = (overrides: Partial<SessionInfo> = {}): SessionInfo => ({
  id: ref.externalSessionId,
  projectID: "project-1",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 2 },
  location: { directory: "/repo" },
  model,
  ...overrides,
});
export type NativeRequest = {
  method: string;
  url: URL;
  body: Record<string, JSONType>;
  signal?: AbortSignal;
};
export const nativeClient = (
  handle: (request: NativeRequest) => Response | Promise<Response>,
  signal?: AbortSignal,
): OpenCodeClient =>
  OpenCode.make({
    baseUrl: connection.endpoint,
    headers: {
      Authorization: `Basic ${Buffer.from(`opencode:${connection.authentication.password}`).toString("base64")}`,
    },
    fetch: Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input.toString());
        const body =
          init?.body !== undefined && init.body !== null
            ? z
                .custom<Record<string, JSONType>>(
                  (value) => z.record(z.string(), z.json()).safeParse(value).success,
                )
                .parse(JSON.parse(z.string().parse(init.body)))
            : {};
        const requestSignal =
          signal && init?.signal
            ? AbortSignal.any([signal, init.signal])
            : (init?.signal ?? signal);
        const request: NativeRequest = {
          url,
          method: init?.method ?? "GET",
          body,
        };
        if (requestSignal) request.signal = requestSignal;
        return handle(request);
      },
      { preconnect: () => {} },
    ),
  });
export const response = <Data>(data: Data) => Response.json({ data });
export const noContent = () => new Response(null, { status: 204 });
export const location = {
  directory: "/repo",
  project: { id: "project-1", directory: "/repo", canonical: "/repo" },
};
export const cursorPage = <Item>(data: Item[], next: string | null = null) =>
  Response.json({ data, cursor: { next, prev: null } });

/** The answer of OpenCode to an accepted prompt. */
export const acceptedPrompt = ({
  id,
  payload,
  sessionID = ref.externalSessionId,
  delivery = "queue",
}: {
  id: JSONType;
  payload: JSONType;
  sessionID?: string;
  delivery?: JSONType;
}) => response({ id, sessionID, type: "user", payload, delivery, time: { created: 8 } });

export const sessionLogResponse = (sessionID: string, events: readonly V2Event[] = []) =>
  new Response(
    [...events, { type: "log.synced", aggregateID: sessionID }]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

type NativeControllerFixture = {
  controller: OpencodeSdkAdapter;
  client: OpenCodeClient;
  requests: NativeRequest[];
};

export const createController = (
  handle: (request: NativeRequest) => Response | Promise<Response>,
  {
    settings = { defaults: [], role: [] },
    migration = { status: "completed" },
  }: { settings?: OpenCodeCreationSettings; migration?: JSONType } = {},
): NativeControllerFixture => {
  const requests: NativeRequest[] = [];
  const client = nativeClient((request) => {
    requests.push(request);
    if (request.url.pathname.endsWith("/migration/v1")) return Response.json(migration);
    // A history read lists the inbox with the messages. These conversations wait for nothing.
    if (request.method === "GET" && /^\/api\/session\/[^/]+\/inbox$/.test(request.url.pathname))
      return response([]);
    return handle(request);
  });
  const controller = new OpencodeSdkAdapter(
    connection,
    {
      createClient: () => client,
      resolveCreationSettings: async (_scope: AgentSessionScope) => settings,
      resolveWorkflowRolePolicy: testWorkflowRolePolicy,
    },
    {
      readDirectory: async (_directory, read) => read(),
      ensureMcp: async () => {},
      restoreMcp: async () => {},
      awaitGenerationModel: async () => {},
      admitted: () => {},
      projectHistory: (_sessionID, messages) => projectMessages(messages),
    },
  );
  return { controller, requests, client };
};
export const eventChannel = () => {
  const events: V2Event[] = [{ id: "connected-1", type: "server.connected", data: {} }];
  let wake: (() => void) | undefined;
  let ended = false;
  return {
    push: (event: V2Event) => {
      events.push(event);
      wake?.();
    },
    /** Ends the native event stream, as when the OpenCode server stops. */
    end: () => {
      ended = true;
      wake?.();
    },
    // SAFETY: The test channel yields every event. The client type narrows the
    // stream by the requested event types, and the test channel does not filter.
    subscribe: (({ signal }: { signal?: AbortSignal } = {}) => ({
      async *[Symbol.asyncIterator]() {
        const onAbort = () => wake?.();
        signal?.addEventListener("abort", onAbort);
        try {
          while (!signal?.aborted && !ended) {
            const event = events.shift();
            if (event) yield event;
            else
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
          }
        } finally {
          signal?.removeEventListener("abort", onAbort);
        }
      },
    })) as OpenCodeClient["event"]["subscribe"],
  };
};
