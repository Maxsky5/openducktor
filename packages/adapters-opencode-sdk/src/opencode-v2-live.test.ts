import { describe, expect, test } from "bun:test";
import type { SessionInfo, SessionInboxInfo, SessionMessageInfo, V2Event } from "@opencode/client";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import {
  AgentSessionMessageRefusedError,
  AgentSessionTurnActiveError,
  type AgentSessionHistoryMessage,
} from "@openducktor/core";
import {
  MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
  hostEventEnvelopeSchema,
} from "@openducktor/contracts";
import { OpenCodeOperationError } from "./opencode-client";
import { createOpenCodeRuntimeProbes } from "./opencode-runtime-probes";
import { OpenCodeLiveMessageProjector } from "./opencode-live-message-projector";
import { projectMessage, projectMessages } from "./opencode-message-projection";
import type { OpencodeSessionRuntimeSignal } from "./opencode-session-runtime-signals";
import {
  connection,
  ref,
  session,
  response,
  noContent,
  cursorPage,
  location,
  model,
} from "./opencode-v2.test-support";
import {
  OPENCODE_GLOBAL_CONFIG_DIRECTORY,
  backgroundLaunch,
  durable,
  prepareFixture,
} from "./opencode-v2-live.test-support";

const sessionCreated = (detail: SessionInfo): Extract<V2Event, { type: "session.created" }> => {
  const event: Extract<V2Event, { type: "session.created" }> = {
    id: `created_${detail.id}`,
    created: detail.time.created,
    type: "session.created",
    durable: { aggregateID: detail.id, seq: 1, version: 1 },
    data: {
      sessionID: detail.id,
      projectID: detail.projectID,
      location: detail.location,
      slug: detail.id,
      version: "2.0.24",
    },
  };
  if (detail.parentID) event.data.parentID = detail.parentID;
  return event;
};
describe("OpenCode V2 cleanup status", () => {
  const fixture = (read: (url: URL) => Response) => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith("/migration/v1")) return Response.json({ status: "completed" });
        if (url.pathname === `/api/session/${ref.externalSessionId}`) return response(session());
        return read(url);
      },
    });
    return {
      probes: createOpenCodeRuntimeProbes({ ...connection, endpoint: server.url.toString() }),
      close: () => server.stop(true),
    };
  };
  const inboxBase = {
    id: "inbox_pending",
    sessionID: ref.externalSessionId,
    time: { created: 3 },
    delivery: "queue" as const,
  };
  test.each([
    { label: "idle", active: {}, inbox: [], live: false },
    {
      label: "another session running",
      active: { ses_other: { type: "running" } },
      inbox: [],
      live: false,
    },
    {
      label: "selected session running",
      active: { [ref.externalSessionId]: { type: "running" } },
      inbox: [],
      live: true,
    },
    ...(
      [
        { ...inboxBase, type: "user", payload: { text: "Follow-up" } },
        { ...inboxBase, type: "synthetic", payload: { text: "Native follow-up" } },
        { ...inboxBase, type: "compaction", payload: {} },
        {
          ...inboxBase,
          type: "move",
          payload: { projectID: "project-1", location: { directory: "/next" } },
        },
      ] satisfies SessionInboxInfo[]
    ).map((item) => ({ label: `queued ${item.type}`, active: {}, inbox: [item], live: true })),
  ])("reports native cleanup status for $label", async ({ active, inbox, live }) => {
    let pending = inbox;
    const probe = fixture((url) => {
      if (url.pathname === "/api/session/active") return response(active);
      expect(url.pathname).toBe(`/api/session/${ref.externalSessionId}/inbox`);
      return response(pending);
    });
    try {
      expect(await probe.probes.probeSessionStatus(ref)).toEqual({
        supported: true,
        hasLiveSession: live,
      });
      if (inbox.length > 0) {
        pending = [];
        expect(await probe.probes.probeSessionStatus(ref)).toEqual({
          supported: true,
          hasLiveSession: false,
        });
      }
    } finally {
      await probe.close();
    }
  });

  test.each([
    { path: "/api/session/active", malformed: false, code: "request_failed" },
    {
      path: `/api/session/${ref.externalSessionId}/inbox`,
      malformed: false,
      code: "request_failed",
    },
    {
      path: `/api/session/${ref.externalSessionId}/inbox`,
      malformed: true,
      code: "invalid_runtime_response",
    },
  ])(
    "maps cleanup status failures for $path, malformed=$malformed",
    async ({ path, malformed, code }) => {
      const probe = fixture((url) =>
        url.pathname === path
          ? malformed
            ? new Response("{invalid", { headers: { "content-type": "application/json" } })
            : Response.json({ message: "Status unavailable" }, { status: 503 })
          : response(url.pathname === "/api/session/active" ? {} : []),
      );
      try {
        await expect(probe.probes.probeSessionStatus(ref)).rejects.toMatchObject({
          failure: {
            kind: "runtime_operation",
            runtimeOperationFailure: {
              ...ref,
              operation: "read live status",
              code,
              nativeReason: expect.stringContaining(malformed ? "MalformedResponse" : "503"),
              nextAction: expect.stringContaining("retry"),
            },
          },
        });
      } finally {
        await probe.close();
      }
    },
  );
});
describe("OpenCode V2 live observation", () => {
  test.each([
    ["no title", undefined],
    ["an empty title", ""],
  ] as const)("names a conversation with %s by the runtime label", async (_case, title) => {
    const detail = session(title === undefined ? {} : { title });
    const fixture = prepareFixture(({ url }) =>
      url.pathname === "/api/session/ses_saved" ? response(detail) : undefined,
    );
    const runtime = await fixture.prepare();
    try {
      const read = await runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
      ]);
      expect(read.sources).toMatchObject([
        { externalSessionId: ref.externalSessionId, title: "OpenCode" },
      ]);
    } finally {
      await runtime.release();
    }
  });

  test.each(["session.created", "session.moved"] as const)(
    "rejects an authoritative directory change in %s even without a publisher location",
    async (type) => {
      const fixture = prepareFixture();
      const runtime = await fixture.prepare();
      const failed = Promise.withResolvers<OpencodeSessionRuntimeSignal>();
      try {
        await runtime.connection.readSessionSources(ref, [
          { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
        ]);
        await runtime.startForwarding((signal) => {
          if (signal.type === "fault" || signal.type === "session_fault") failed.resolve(signal);
          if (signal.type === "runtime_notice")
            failed.reject(new Error("Directory change was accepted"));
        });
        fixture.channel.push(
          type === "session.created"
            ? sessionCreated(session({ location: { directory: "/moved" } }))
            : {
                id: "evt_moved",
                type,
                created: 10,
                durable,
                data: {
                  sessionID: ref.externalSessionId,
                  projectID: "project-2",
                  location: { directory: "/moved" },
                },
              },
        );
        fixture.channel.push({
          id: "evt_move_observed",
          type: "tui.toast.show",
          data: { message: "Directory change observed", variant: "warning" },
        });
        // The directory change faults the conversation, and the runtime keeps its other ones.
        expect(await failed.promise).toMatchObject({
          type: "session_fault",
          externalSessionId: ref.externalSessionId,
          statusUnavailable: true,
          runtimeOperationFailure: { ...ref, code: "identity_mismatch" },
        });
      } finally {
        await runtime.release();
      }
    },
  );

  test("forwards global command and directory skill updates without admitted conversations", async () => {
    const fixture = prepareFixture();
    const runtime = await fixture.prepare();
    const signals: OpencodeSessionRuntimeSignal[] = [];
    const observed = Promise.withResolvers<void>();
    try {
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (signal.type === "runtime_notice") observed.resolve();
      });
      fixture.channel.push({ id: "evt_commands", type: "command.updated", data: {} });
      fixture.channel.push({
        id: "evt_skills",
        type: "skill.updated",
        location: { directory: ref.workingDirectory },
        data: {},
      });
      fixture.channel.push({
        id: "evt_observed",
        type: "tui.toast.show",
        data: { message: "Updates observed", variant: "warning" },
      });
      await observed.promise;
      expect(signals.filter((signal) => signal.type === "catalog_invalidated")).toEqual([
        { type: "catalog_invalidated" },
        { type: "catalog_invalidated", workingDirectory: ref.workingDirectory },
      ]);
    } finally {
      await runtime.release();
    }
  });

  test.each([
    { label: "global HTTP failure", reason: "503", malformed: false, scoped: false },
    {
      label: "directory malformed JSON",
      reason: "MalformedResponse",
      malformed: true,
      scoped: true,
    },
  ])(
    "keeps observation and controls after plugin diagnostics $label",
    async ({ reason, malformed, scoped }) => {
      let failPlugins = true;
      const fixture = prepareFixture(({ url }) => {
        if (url.pathname !== "/api/plugin") return undefined;
        if (failPlugins)
          return malformed
            ? new Response("{invalid", { headers: { "content-type": "application/json" } })
            : Response.json({ message: "Plugin diagnostics unavailable" }, { status: 503 });
        return Response.json({
          location: { directory: ref.workingDirectory },
          data: [
            {
              id: "test-plugin",
              source: { type: "sdk" },
              features: {},
              state: { status: "failed", error: "Plugin initialization failed" },
            },
          ],
        });
      });
      const runtime = await fixture.prepare();
      const diagnosed =
        Promise.withResolvers<
          Extract<OpencodeSessionRuntimeSignal, { type: "runtime_notice" | "fault" }>
        >();
      const observed = Promise.withResolvers<void>();
      const refreshed = Promise.withResolvers<OpencodeSessionRuntimeSignal>();
      const signals: OpencodeSessionRuntimeSignal[] = [];
      const updated: Extract<V2Event, { type: "plugin.updated" }> = {
        id: "evt_plugin_failure",
        type: "plugin.updated",
        data: {},
      };
      if (scoped) updated.location = { directory: ref.workingDirectory };
      try {
        const restored = await runtime.connection.readSessionSources(ref, [
          { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
        ]);
        expect(restored.failures).toEqual([]);
        expect(restored.sources).toHaveLength(1);
        await runtime.startForwarding((signal) => {
          signals.push(signal);
          if (signal.type === "runtime_notice" || signal.type === "fault")
            diagnosed.resolve(signal);
          if (signal.type === "runtime_notice") {
            if (signal.message === "Session events observed") observed.resolve();
            if (
              signal.message ===
              "OpenCode plugin 'test-plugin' failed: Plugin initialization failed"
            )
              refreshed.resolve(signal);
          }
        });
        fixture.channel.push(updated);
        const diagnostic = await diagnosed.promise;
        expect(diagnostic.type).toBe("runtime_notice");
        expect(diagnostic.message).toContain("OpenCode could not read plugin diagnostics.");
        expect(diagnostic.message).toContain(reason);
        expect(diagnostic.message).toContain(
          "Check OpenCode's reported error and retry this action.",
        );
        fixture.channel.push({
          id: "evt_session_started",
          type: "session.execution.started",
          created: 6,
          data: { sessionID: ref.externalSessionId },
        });
        fixture.channel.push({
          id: "evt_after_plugin_failure",
          type: "tui.toast.show",
          data: { message: "Session events observed", variant: "warning" },
        });
        await observed.promise;
        expect(signals).toContainEqual(
          expect.objectContaining({
            type: "session_event",
            externalSessionId: ref.externalSessionId,
            event: expect.objectContaining({
              type: "session_status",
              status: { type: "busy", message: null },
            }),
          }),
        );
        expect(
          await runtime.connection.updateSessionTitle({ ...ref, title: "After plugin failure" }),
        ).toMatchObject({ status: "renamed" });
        expect(
          fixture.requests
            .filter(
              ({ method, url }) =>
                method === "PATCH" && url.pathname === `/api/session/${ref.externalSessionId}`,
            )
            .at(-1)?.body.title,
        ).toBe("After plugin failure");
        failPlugins = false;
        fixture.channel.push({ ...updated, id: "evt_plugin_recovery" });
        expect(await refreshed.promise).toMatchObject({ type: "runtime_notice" });
        const invalidated = scoped
          ? { type: "catalog_invalidated", workingDirectory: ref.workingDirectory }
          : { type: "catalog_invalidated" };
        expect(signals.filter((signal) => signal.type === "catalog_invalidated")).toEqual([
          invalidated,
          invalidated,
        ]);
        expect(signals.some((signal) => signal.type === "fault")).toBe(false);
      } finally {
        await runtime.release();
      }
    },
  );

  test.each([
    { label: "HTTP failure", code: "request_failed", reason: "503", malformed: false },
    {
      label: "malformed JSON",
      code: "invalid_runtime_response",
      reason: "MalformedResponse",
      malformed: true,
    },
  ])("isolates approval location $label to its session", async ({ code, reason, malformed }) => {
    const other = {
      ...ref,
      workspaceId: "other",
      workingDirectory: "/other",
      externalSessionId: "ses_other",
    };
    let failLocation = false;
    const fixture = prepareFixture(({ url, method }) => {
      if (url.pathname === "/api/location") {
        const directory = url.searchParams.get("location[directory]")!;
        if (failLocation && directory === ref.workingDirectory)
          return malformed
            ? new Response("{invalid", { headers: { "content-type": "application/json" } })
            : Response.json({ message: "Location unavailable" }, { status: 503 });
        return Response.json({
          ...location,
          directory,
          project: { ...location.project, directory },
        });
      }
      if (method === "GET" && url.pathname === `/api/session/${other.externalSessionId}`)
        return response(
          session({ id: other.externalSessionId, location: { directory: other.workingDirectory } }),
        );
      return undefined;
    });
    const runtime = await fixture.prepare();
    const failed = Promise.withResolvers<OpencodeSessionRuntimeSignal>();
    const observed = Promise.withResolvers<void>();
    const approved = Promise.withResolvers<OpencodeSessionRuntimeSignal>();
    const signals: OpencodeSessionRuntimeSignal[] = [];
    const ask: Extract<V2Event, { type: "permission.asked" }> = {
      id: "evt_permission",
      type: "permission.asked",
      created: 5,
      location: { directory: ref.workingDirectory },
      data: {
        id: "permission-1",
        sessionID: ref.externalSessionId,
        action: "shell",
        resources: ["pwd"],
      },
    };
    try {
      for (const identity of [ref, other])
        await runtime.connection.readSessionSources(identity, [
          { ...identity, sessionScope: { kind: "repository", workspaceId: identity.workspaceId } },
        ]);
      expect(
        await runtime.connection.updateSessionTitle({ ...other, title: "Before failure" }),
      ).toMatchObject({ status: "renamed" });
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (signal.type === "session_fault" || signal.type === "fault") failed.resolve(signal);
        if (signal.type === "session_event") {
          if (signal.externalSessionId === other.externalSessionId) observed.resolve();
          if (signal.event.type === "approval_required") approved.resolve(signal);
        }
      });
      failLocation = true;
      fixture.channel.push(ask);
      expect(await failed.promise).toMatchObject({
        type: "session_fault",
        externalSessionId: ref.externalSessionId,
        runtimeOperationFailure: {
          ...ref,
          operation: "read approval location",
          code,
          nativeReason: expect.stringContaining(reason),
          nextAction: expect.stringContaining("retry"),
        },
      });
      fixture.channel.push({
        id: "evt_other_started",
        type: "session.execution.started",
        created: 6,
        data: { sessionID: other.externalSessionId },
      });
      await observed.promise;
      expect(
        await runtime.connection.updateSessionTitle({ ...other, title: "After failure" }),
      ).toMatchObject({ status: "renamed" });
      expect(
        fixture.requests
          .filter(
            ({ url, method }) =>
              method === "PATCH" && url.pathname === `/api/session/${other.externalSessionId}`,
          )
          .at(-1)?.body.title,
      ).toBe("After failure");
      failLocation = false;
      fixture.channel.push({ ...ask, id: "evt_permission_retry" });
      expect(await approved.promise).toMatchObject({
        type: "session_event",
        externalSessionId: ref.externalSessionId,
        event: { type: "approval_required", requestId: ask.data.id },
      });
      expect(signals.some((signal) => signal.type === "fault")).toBe(false);
    } finally {
      await runtime.release();
    }
  });

  test.each([
    { role: "spec", allowed: ["odt_set_task_artifact"], blocked: "odt_apply_workflow_event" },
    { role: "planner", allowed: ["odt_set_task_artifact"], blocked: "odt_apply_workflow_event" },
    {
      role: "build",
      allowed: ["odt_apply_workflow_event", "odt_set_task_artifact"],
      blocked: "odt_list_workspaces",
    },
    { role: "qa", allowed: ["odt_set_task_artifact"], blocked: "odt_apply_workflow_event" },
  ] as const)(
    "admits $role children without copying parent workflow instructions",
    async ({ role, allowed, blocked }) => {
      const parentPrompt = "Saved custom workflow instructions.";
      const entries = new Map<string, string>([[ref.externalSessionId, parentPrompt]]);
      const nativeRule = { action: "shell", resource: "rm *", effect: "deny" as const };
      const children = [
        session({
          id: "ses_child",
          parentID: ref.externalSessionId,
          agent: "native-reviewer",
          permissions: [nativeRule],
        }),
        session({
          id: "ses_nested",
          parentID: "ses_child",
          agent: "native-researcher",
          permissions: [nativeRule],
        }),
      ];
      const fixture = prepareFixture(({ url, method, body }) => {
        const promptedChild = children.find(
          (item) => url.pathname === `/api/session/${item.id}/prompt`,
        );
        if (promptedChild)
          return response({
            id: body.id,
            sessionID: promptedChild.id,
            type: "user",
            payload: { text: body.text },
            delivery: "prompt",
            time: { created: 3 },
          });
        const child = children.find((item) => url.pathname === `/api/session/${item.id}`);
        if (child) {
          if (method === "PATCH") {
            Object.assign(child, body);
            return noContent();
          }
          return response(child);
        }
        const instruction = url.pathname.match(
          /^\/api\/experimental\/session\/([^/]+)\/instructions\/entries(?:\/openducktor.workflow)?$/,
        );
        if (instruction) {
          const id = instruction[1]!;
          if (method === "PUT") {
            entries.set(id, z.string().parse(body.value));
            return noContent();
          }
          const prompt = entries.get(id);
          return response(
            prompt === undefined ? [] : [{ key: "openducktor.workflow", value: prompt }],
          );
        }
        return undefined;
      });
      const runtime = await fixture.prepare();
      const admitted = new Map(children.map((child) => [child.id, Promise.withResolvers<void>()]));
      const sources: Extract<OpencodeSessionRuntimeSignal, { type: "session_source" }>[] = [];
      const sessionScope = {
        kind: "workflow" as const,
        workspaceId: "repo",
        taskId: "task-1",
        role,
      };
      try {
        await runtime.connection.readSessionSources(ref, [{ ...ref, sessionScope }]);
        await runtime.startForwarding((signal) => {
          if (signal.type === "session_source" && admitted.has(signal.source.externalSessionId)) {
            sources.push(signal);
            admitted.get(signal.source.externalSessionId)!.resolve();
          }
          if (signal.type === "fault" || signal.type === "session_fault")
            for (const ready of admitted.values()) ready.reject(new Error(signal.message));
        });
        for (const child of children) {
          fixture.channel.push(sessionCreated(child));
          await admitted.get(child.id)!.promise;
          expect(entries.has(child.id)).toBe(false);
          expect(child.permissions).toContainEqual(nativeRule);
          for (const action of allowed) {
            expect(child.permissions).toContainEqual({
              action,
              resource: "*",
              effect: "allow",
            });
          }
          expect(child.permissions).toContainEqual({
            action: blocked,
            resource: "*",
            effect: "deny",
          });
          if (role !== "build")
            expect(child.permissions).toContainEqual({
              action: "edit",
              resource: "*",
              effect: "deny",
            });
          // Child reattachment also leaves instructions with the native child agent.
          await runtime.connection.resumeSession({
            ...ref,
            externalSessionId: child.id,
            sessionScope,
            runtimePolicy: { kind: "opencode" },
            systemPrompt: parentPrompt,
          });
          expect(entries.has(child.id)).toBe(false);
          await runtime.connection.sendUserMessage({
            ...ref,
            externalSessionId: child.id,
            sessionScope,
            runtimePolicy: { kind: "opencode" },
            delivery: "new_turn",
            systemPrompt: parentPrompt,
            parts: [{ kind: "text", text: "Review the delegated task" }],
          });
          expect(entries.has(child.id)).toBe(false);
        }
        expect(entries.get(ref.externalSessionId)).toBe(parentPrompt);
        expect(children.map((child) => child.agent)).toEqual([
          "native-reviewer",
          "native-researcher",
        ]);
        expect(
          sources.map(({ source }) => ({
            parent: source.parentExternalSessionId,
            association: source.sessionAssociation,
          })),
        ).toEqual([
          { parent: ref.externalSessionId, association: sessionScope },
          { parent: "ses_child", association: sessionScope },
        ]);
      } finally {
        await runtime.release();
      }
    },
  );
  test("keeps other workspaces observable and controllable after a child permission update fails", async () => {
    const other = {
      ...ref,
      workspaceId: "other",
      workingDirectory: "/other",
      externalSessionId: "ses_other",
    };
    let attachingChild = false;
    const fixture = prepareFixture((request) => {
      const { url, method } = request;
      if (attachingChild && method === "PATCH" && url.pathname === "/api/session/ses_child")
        return Response.json({ message: "Permission update failed." }, { status: 500 });
      if (method === "GET" && url.pathname === "/api/session/ses_child")
        return response(session({ id: "ses_child", parentID: ref.externalSessionId }));
      if (method === "GET" && url.pathname === "/api/session/ses_other")
        return response(
          session({ id: other.externalSessionId, location: { directory: "/other" } }),
        );
      if (url.pathname.endsWith("/instructions/entries"))
        return response(
          url.pathname.includes("ses_saved")
            ? [{ key: "openducktor.workflow", value: "Planner instructions." }]
            : [],
        );
      if (
        url.pathname === "/api/location" &&
        url.searchParams.get("location[directory]") === "/other"
      )
        return Response.json({
          ...location,
          directory: "/other",
          project: { ...location.project, directory: "/other" },
        });
      return undefined;
    });
    const runtime = await fixture.prepare();
    const signals: OpencodeSessionRuntimeSignal[] = [];
    const failed = Promise.withResolvers<OpencodeSessionRuntimeSignal>();
    const observed = Promise.withResolvers<void>();
    try {
      await runtime.connection.readSessionSources(ref, [
        {
          ...ref,
          sessionScope: {
            kind: "workflow",
            workspaceId: "repo",
            taskId: "task-1",
            role: "planner",
          },
        },
      ]);
      await runtime.connection.readSessionSources(other, [
        { ...other, sessionScope: { kind: "repository", workspaceId: other.workspaceId } },
      ]);
      attachingChild = true;
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (signal.type === "fault" || signal.type === "session_fault") failed.resolve(signal);
        if (signal.type === "session_event" && signal.externalSessionId === other.externalSessionId)
          observed.resolve();
      });
      fixture.channel.push({
        id: "evt_child_created",
        type: "session.created",
        created: 5,
        durable: { aggregateID: "ses_child", seq: 1, version: 1 },
        data: {
          sessionID: "ses_child",
          projectID: "project-1",
          location: { directory: ref.workingDirectory },
          parentID: ref.externalSessionId,
          slug: "child",
          version: "2.0.24",
        },
      });
      expect(await failed.promise).toMatchObject({
        type: "session_fault",
        externalSessionId: ref.externalSessionId,
        runtimeOperationFailure: {
          runtimeKind: "opencode",
          runnerId: ref.runnerId,
          workspaceId: ref.workspaceId,
          workingDirectory: ref.workingDirectory,
          code: "request_failed",
          operation: "install child session controls",
          externalSessionId: "ses_child",
          nextAction:
            "Check OpenCode's reported error and retry this action. Saved links and input are unchanged.",
        },
      });
      fixture.channel.push({
        id: "evt_other_started",
        type: "session.execution.started",
        created: 6,
        data: { sessionID: other.externalSessionId },
      });
      await observed.promise;
      const resumed = await runtime.connection.resumeSession({
        ...other,
        runtimePolicy: { kind: "opencode" },
        sessionScope: { kind: "repository", workspaceId: other.workspaceId },
      });
      expect(resumed).toMatchObject({ externalSessionId: other.externalSessionId });
      expect(signals.some((signal) => signal.type === "fault")).toBe(false);
      expect(
        signals.some(
          (signal) =>
            signal.type === "session_source" && signal.source.externalSessionId === "ses_child",
        ),
      ).toBe(false);
    } finally {
      await runtime.release();
    }
  });

  test("restores the stored workflow prompt without the instructions of OpenCode on reconnect", async () => {
    const fixture = prepareFixture(({ url }) => {
      if (url.pathname.endsWith("/instructions/entries"))
        return response([
          { key: "openducktor.workflow", value: "OpenDucktor Planner instructions." },
        ]);
      if (url.pathname.endsWith("/message"))
        return cursorPage([
          {
            id: "msg_update",
            type: "system",
            time: { created: 3 },
            text: "Native tools changed.",
            metadata: { notice: "instructions", instructionSources: ["core/codemode"] },
          },
          // The notice of a tool call that OpenCode migrated from its version 1 storage.
          { id: "msg_legacy", type: "system", time: { created: 4 }, text: "Legacy tool notice." },
        ]);
      return undefined;
    });
    const runtime = await fixture.prepare();
    const notices: OpencodeSessionRuntimeSignal[] = [];
    const restored = Promise.withResolvers<void>();
    try {
      await runtime.connection.readSessionSources(ref, [
        {
          ...ref,
          sessionScope: {
            kind: "workflow",
            workspaceId: "repo",
            taskId: "task-1",
            role: "planner",
          },
        },
      ]);
      await runtime.startForwarding((signal) => {
        if (signal.type === "fault") restored.reject(new Error(signal.message));
        if (signal.type !== "session_event" || signal.event.type !== "session_policy_notice")
          return;
        notices.push(signal);
        if (signal.event.messageId === "msg_legacy") restored.resolve();
      });
      fixture.channel.push({ id: "connected-2", type: "server.connected", data: {} });
      await restored.promise;
      expect(notices).toMatchObject([
        {
          provenance: "baseline",
          event: {
            messageId: `history:system-prompt:${ref.externalSessionId}`,
            message: "System prompt:\n\nOpenDucktor Planner instructions.",
          },
        },
        {
          provenance: "baseline",
          event: { messageId: "msg_legacy", message: "Legacy tool notice." },
        },
      ]);
      expect(fixture.requests.every(({ method }) => method === "GET")).toBe(true);
    } finally {
      await runtime.release();
    }
  });

  test.each([
    ["instructions", "idle"],
    ["prompt", "idle"],
    ["command", "idle"],
    ["instructions", "running"],
    ["prompt", "running"],
  ] as const)(
    "settles preparation after a native %s rejection while %s",
    async (rejection, activity) => {
      let rejectRead = false;
      let sends = 0;
      const fixture = prepareFixture(({ url, method }) => {
        if (url.pathname === "/api/session/active")
          return response(
            activity === "running" ? { [ref.externalSessionId]: { type: "running" } } : {},
          );
        if (
          rejectRead &&
          (rejection === "instructions"
            ? method === "PUT" && url.pathname.includes("/instructions/entries/")
            : url.pathname.endsWith(`/${rejection}`))
        ) {
          rejectRead = false;
          return Response.json({ message: "Native validation failed" }, { status: 503 });
        }
        if (method === "PUT" && url.pathname.includes("/instructions/entries/")) return noContent();
        return undefined;
      });
      const runtime = await fixture.prepare();
      const input = {
        ...ref,
        runtimePolicy: { kind: "opencode" as const },
        sessionScope: { kind: "repository" as const, workspaceId: "repo" },
      };
      const statuses: string[] = [];
      try {
        await expect(runtime.connection.resumeSession(input)).resolves.toMatchObject({
          status: activity === "running" ? "running" : "idle",
        });
        await runtime.startForwarding((signal) => {
          if (signal.type !== "session_event" || signal.event.type !== "session_status") return;
          statuses.push(signal.event.status.type);
        });
        rejectRead = true;
        await expect(
          runtime.connection.sendUserMessage(
            {
              ...input,
              systemPrompt: "Current instructions",
              parts:
                rejection === "command"
                  ? [
                      {
                        kind: "slash_command",
                        command: { name: "review", trigger: "review", source: "custom" },
                      },
                    ]
                  : [{ kind: "text", text: "Retain draft" }],
            },
            {
              onSent: () => {
                sends++;
              },
            },
          ),
        ).rejects.toThrow("UnexpectedStatus: 503");
        expect(statuses).toEqual(["busy", activity === "running" ? "busy" : "idle"]);
        expect(sends).toBe(rejection === "instructions" ? 0 : 1);
        expect((await runtime.connection.readSessionSources(ref)).sources[0]?.runtimeActivity).toBe(
          activity,
        );
        expect(fixture.requests.some(({ url }) => /\/(prompt|command)$/.test(url.pathname))).toBe(
          rejection !== "instructions",
        );
      } finally {
        await runtime.release();
      }
    },
  );

  test.each(["failed", "pending", "missing"] as const)(
    "allows native decisions, form replies, and compaction while the MCP bridge is %s",
    async (bridgeStatus) => {
      let bridgeFailed = false;
      const fixture = prepareFixture(({ url, method }) => {
        if (bridgeFailed && url.pathname === "/api/mcp")
          return Response.json({
            location: { directory: "/repo" },
            data:
              bridgeStatus === "missing"
                ? []
                : [
                    {
                      name: "openducktor",
                      status:
                        bridgeStatus === "failed"
                          ? { status: "failed", error: "Bridge unavailable" }
                          : { status: "pending" },
                    },
                  ],
          });
        if (
          method === "POST" &&
          /\/(permission\/permission_native\/reply|form\/form_native\/reply)$/.test(url.pathname)
        )
          return noContent();
        if (url.pathname.endsWith("/form/form_native"))
          return response({
            id: "form_native",
            sessionID: ref.externalSessionId,
            title: "Choose",
            fields: [{ key: "answer", type: "string", title: "Answer" }],
          });
        if (url.pathname.endsWith("/compact"))
          return response({
            id: "msg_compact",
            sessionID: ref.externalSessionId,
            type: "compaction",
            payload: {},
            delivery: "prompt",
            time: { created: 10 },
          });
        return undefined;
      });
      const runtime = await fixture.prepare();
      try {
        await runtime.connection.resumeSession({
          ...ref,
          runtimePolicy: { kind: "opencode" },
          sessionScope: { kind: "repository", workspaceId: "repo" },
        });
        bridgeFailed = true;
        fixture.requests.length = 0;
        for (const outcome of ["approve_once", "approve_always", "reject"] as const)
          await runtime.connection.replyApproval({
            ref,
            nativeRequestId: "permission_native",
            outcome,
          });
        await runtime.connection.replyQuestion({
          ref,
          nativeRequestId: "form_native",
          answers: [["Keep this answer"]],
        });
        await expect(
          runtime.connection.sendUserMessage({
            ...ref,
            runtimePolicy: { kind: "opencode" },
            sessionScope: { kind: "repository", workspaceId: "repo" },
            parts: [{ kind: "slash_command", command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND }],
          }),
        ).resolves.toEqual({
          type: "command_accepted",
          commandName: "compact",
          inputId: "msg_compact",
        });
        expect(
          fixture.requests.filter(({ method }) => method === "POST").map(({ body }) => body),
        ).toEqual([
          { decision: "once" },
          { decision: "always" },
          { decision: "reject" },
          { answer: { answer: "Keep this answer" } },
          { delivery: "queue" },
        ]);
        expect(fixture.requests.some(({ url }) => url.pathname === "/api/mcp")).toBe(false);
      } finally {
        await runtime.release();
      }
    },
  );

  test.each([
    {
      stage: "migration",
      page: null,
      responseType: "HTTP",
      code: "request_failed",
      reason: "UnexpectedStatus: 503",
    },
    {
      stage: "migration",
      page: null,
      responseType: "malformed JSON",
      code: "invalid_runtime_response",
      reason: "MalformedResponse",
    },
    {
      stage: "migration",
      page: null,
      responseType: "invalid status",
      code: "invalid_runtime_response",
      reason: "status",
    },
    {
      stage: "page 1",
      page: 1,
      responseType: "HTTP",
      code: "request_failed",
      reason: "UnexpectedStatus: 503",
    },
    {
      stage: "page 1",
      page: 1,
      responseType: "malformed JSON",
      code: "invalid_runtime_response",
      reason: "MalformedResponse",
    },
    {
      stage: "page 2",
      page: 2,
      responseType: "HTTP",
      code: "request_failed",
      reason: "UnexpectedStatus: 503",
    },
    {
      stage: "page 2",
      page: 2,
      responseType: "malformed JSON",
      code: "invalid_runtime_response",
      reason: "MalformedResponse",
    },
  ])(
    "maps $responseType import failures at $stage",
    async ({ page, responseType, code, reason }) => {
      const cursors: (string | null)[] = [];
      const fixture = prepareFixture(({ url }) => {
        if (page === null) {
          if (!url.pathname.endsWith("/migration/v1")) return undefined;
        } else {
          if (url.pathname !== "/api/session") return undefined;
          cursors.push(url.searchParams.get("cursor"));
          if (cursors.length < page)
            return Response.json({ data: [session()], cursor: { next: "next_page", prev: null } });
        }
        if (responseType === "invalid status") return Response.json({ status: "unknown" });
        return responseType === "HTTP"
          ? Response.json({ message: "Native import failed" }, { status: 503 })
          : new Response("{not-json", { headers: { "content-type": "application/json" } });
      });
      const runtime = await fixture.prepare();
      try {
        const iterator = runtime.sessionImport
          .scanSessions({
            runnerId: ref.runnerId,
            workspaceId: ref.workspaceId,
            signal: new AbortController().signal,
          })
          [Symbol.asyncIterator]();
        if (page === 2)
          expect(await iterator.next()).toEqual({
            done: false,
            value: [
              {
                externalSessionId: ref.externalSessionId,
                runtimeKind: "opencode",
                workingDirectory: ref.workingDirectory,
                title: null,
                updatedAt: 2,
              },
            ],
          });
        const failure = await iterator.next().catch((cause: unknown) => cause);
        expect(failure).toBeInstanceOf(OpenCodeOperationError);
        if (!(failure instanceof OpenCodeOperationError))
          throw new Error("Expected import failure");
        expect(failure.failure).toMatchObject({
          kind: "runtime_operation",
          runtimeOperationFailure: {
            runtimeKind: "opencode",
            runnerId: ref.runnerId,
            workspaceId: ref.workspaceId,
            operation: "list native conversations",
            code,
            nativeReason: expect.stringContaining(reason),
            nextAction:
              "Check OpenCode's reported error and retry this action. Saved links and input are unchanged.",
          },
        });
        expect(cursors).toEqual(page === null ? [] : page === 1 ? [null] : [null, "next_page"]);
        if (page === null)
          expect(fixture.requests.filter(({ url }) => url.pathname === "/api/session")).toEqual([]);
      } finally {
        await runtime.release();
      }
    },
  );

  test.each([
    {
      label: "session metadata HTTP failure",
      path: "/session/ses_saved",
      operation: "restore the linked conversation",
      code: "request_failed",
      reason: "503",
    },
    {
      label: "snapshot HTTP failure",
      path: "/permission",
      operation: "read the conversation",
      code: "request_failed",
      reason: "503",
    },
    {
      label: "malformed JSON",
      path: "/form",
      operation: "read the conversation",
      code: "invalid_runtime_response",
      reason: "MalformedResponse",
      reply: () => new Response("{not-json", { headers: { "content-type": "application/json" } }),
    },
    {
      label: "malformed snapshot data",
      path: "/form",
      operation: "read the conversation",
      code: "request_failed",
      reason: "map",
      reply: () => response({ invalid: true }),
    },
    {
      label: "child list HTTP failure",
      path: "/api/session",
      operation: "list child conversations",
      code: "request_failed",
      reason: "503",
    },
  ])(
    "reports structured restore failures and unavailable reconnect status for $label",
    async ({ path, operation, code, reason, reply }) => {
      let reconnect = false;
      const fixture = prepareFixture(({ url }) =>
        reconnect && url.pathname.endsWith(path)
          ? (reply?.() ?? Response.json({ message: "Native restore failed" }, { status: 503 }))
          : undefined,
      );
      const runtime = await fixture.prepare();
      const failed = Promise.withResolvers<OpencodeSessionRuntimeSignal>();
      const roots = [
        { ...ref, sessionScope: { kind: "repository" as const, workspaceId: "repo" } },
      ];
      try {
        const initial = await runtime.connection.readSessionSources(ref, roots);
        expect(initial.failures).toEqual([]);
        await runtime.startForwarding((signal) => {
          if (signal.type === "session_fault" || signal.type === "fault") failed.resolve(signal);
        });
        reconnect = true;
        const restored = await runtime.connection.readSessionSources(ref, roots);
        expect(restored.failures).toMatchObject([
          {
            runnerId: ref.runnerId,
            workspaceId: ref.workspaceId,
            workingDirectory: ref.workingDirectory,
            externalSessionId: ref.externalSessionId,
            runtimeOperationFailure: {
              ...ref,
              runtimeKind: "opencode",
              operation,
              code,
              nativeReason: expect.stringContaining(reason),
              nextAction: expect.stringContaining("retry"),
            },
          },
        ]);
        fixture.channel.push({ id: "connected-2", type: "server.connected", data: {} });
        expect(await failed.promise).toMatchObject({
          type: "session_fault",
          externalSessionId: ref.externalSessionId,
          statusUnavailable: true,
          runtimeOperationFailure: restored.failures[0]!.runtimeOperationFailure,
        });
      } finally {
        await runtime.release();
      }
    },
  );

  test.each([
    {
      submission: "prompt",
      type: "session.execution.succeeded",
      data: { sessionID: ref.externalSessionId },
    },
    {
      submission: "prompt",
      type: "session.execution.failed",
      data: { sessionID: ref.externalSessionId, error: { message: "Provider failed" } },
    },
    {
      submission: "prompt",
      type: "session.execution.interrupted",
      data: { sessionID: ref.externalSessionId, reason: "user" },
    },
    {
      submission: "compact",
      type: "session.execution.succeeded",
      data: { sessionID: ref.externalSessionId },
    },
    {
      submission: "prompt",
      type: "stopSession",
      data: { sessionID: ref.externalSessionId },
    },
  ] as const)(
    "keeps $submission active across cold reads and reconnect until $type",
    async ({ submission, ...terminal }) => {
      const submitted = Promise.withResolvers<void>();
      const accepted = Promise.withResolvers<Response>();
      let queued = false;
      const fixture = prepareFixture(({ url }) => {
        if (queued && url.pathname.endsWith("/inbox"))
          return response([
            {
              id: "msg_kickoff",
              sessionID: ref.externalSessionId,
              type: submission === "compact" ? "compaction" : "user",
              payload: submission === "compact" ? {} : { text: "Verify startup" },
              delivery: "prompt",
              time: { created: 10 },
            },
          ]);
        if (url.pathname.endsWith("/interrupt")) return response({ interrupted: false });
        if (!url.pathname.endsWith(`/${submission}`)) return undefined;
        submitted.resolve();
        return accepted.promise;
      });
      const runtime = await fixture.prepare();
      const sessionInput = {
        ...ref,
        runtimePolicy: { kind: "opencode" as const },
        sessionScope: { kind: "repository" as const, workspaceId: "repo" },
      };
      const started = Promise.withResolvers<void>();
      const completed = Promise.withResolvers<void>();
      const restored = Promise.withResolvers<OpencodeSessionRuntimeSignal>();
      const statuses: string[] = [];
      let sending: ReturnType<typeof runtime.connection.sendUserMessage> | undefined;
      try {
        await runtime.connection.resumeSession(sessionInput);
        await runtime.startForwarding((signal) => {
          if (signal.type === "session_source") restored.resolve(signal);
          if (signal.type !== "session_event") return;
          if (signal.event.type === "session_status") {
            statuses.push(signal.event.status.type);
            if (signal.event.timestamp === new Date(20).toISOString()) started.resolve();
            if (signal.event.status.type === "idle") completed.resolve();
          }
          if (signal.event.type === "session_idle") {
            statuses.push("idle");
            if (signal.event.timestamp === new Date(30).toISOString()) completed.resolve();
          }
        });
        sending = runtime.connection.sendUserMessage({
          ...sessionInput,
          parts:
            submission === "compact"
              ? [{ kind: "slash_command", command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND }]
              : [{ kind: "text", text: "Verify startup" }],
        });
        await submitted.promise;
        expect((await runtime.connection.readSessionSources(ref)).sources[0]?.runtimeActivity).toBe(
          "running",
        );
        queued = true;
        accepted.resolve(
          response({
            id: "msg_kickoff",
            sessionID: ref.externalSessionId,
            type: submission === "compact" ? "compaction" : "user",
            payload: submission === "compact" ? {} : { text: "Verify startup" },
            delivery: "prompt",
            time: { created: 10 },
          }),
        );
        await expect(sending).resolves.toMatchObject(
          submission === "compact"
            ? { type: "command_accepted", commandName: "compact" }
            : // Nothing runs ahead of the kickoff in an idle session, so it shows as read.
              { messageId: "msg_kickoff", state: "read" },
        );
        await expect(runtime.connection.resumeSession(sessionInput)).resolves.toMatchObject({
          status: "running",
        });
        expect((await runtime.connection.readSessionSources(ref)).sources[0]?.runtimeActivity).toBe(
          "running",
        );
        fixture.channel.push({ id: "connected-2", type: "server.connected", data: {} });
        expect(await restored.promise).toMatchObject({
          type: "session_source",
          source: { externalSessionId: ref.externalSessionId, runtimeActivity: "running" },
        });
        fixture.channel.push({
          id: "evt_old_idle",
          type: "session.idle",
          created: 19,
          data: { sessionID: ref.externalSessionId },
        });
        if (terminal.type !== "stopSession") {
          fixture.channel.push({
            id: "evt_started",
            type: "session.execution.started",
            created: 20,
            data: { sessionID: ref.externalSessionId },
          });
          await started.promise;
        } else {
          await runtime.connection.readSessionSources(ref);
        }
        expect(statuses).not.toContain("idle");
        if (terminal.type === "stopSession") {
          await runtime.connection.stopSession(sessionInput);
        } else {
          queued = false;
          fixture.channel.push({
            id: "evt_delivered",
            type: "session.inbox.delivered",
            created: 25,
            durable,
            data: { sessionID: ref.externalSessionId, inboxID: "msg_kickoff" },
          });
          fixture.channel.push({
            ...terminal,
            id: "evt_completed",
            created: 30,
            durable: { ...durable, seq: 2 },
          });
        }
        await completed.promise;
        expect((await runtime.connection.readSessionSources(ref)).sources[0]?.runtimeActivity).toBe(
          "idle",
        );
        expect(statuses.at(-1)).toBe("idle");
      } finally {
        accepted.resolve(Response.json({ message: "Cancelled verification" }, { status: 503 }));
        await Promise.allSettled([sending]);
        await runtime.release();
      }
    },
  );

  test.each([
    "native execution",
    "input preparation",
    "execution during command preparation",
    "idle",
    "another conversation running",
  ] as const)("submits custom commands only while idle, with %s", async (activity) => {
    const readStarted = Promise.withResolvers<void>();
    const read = Promise.withResolvers<Response>();
    const observed = Promise.withResolvers<void>();
    let deferRead = false;
    const fixture = prepareFixture(({ url, method }) => {
      if (url.pathname === "/api/session/active")
        return response(
          activity === "native execution"
            ? { [ref.externalSessionId]: true }
            : activity === "another conversation running"
              ? { ses_other: true }
              : {},
        );
      if (deferRead && method === "PUT" && url.pathname.includes("/instructions/entries/")) {
        deferRead = false;
        readStarted.resolve();
        return read.promise;
      }
      if (url.pathname.endsWith("/prompt"))
        return response({
          id: "msg_prepared",
          sessionID: ref.externalSessionId,
          type: "user",
          payload: { text: "Prepare input" },
          delivery: "queue",
          time: { created: 10 },
        });
      if (
        url.pathname.endsWith("/command") ||
        (method === "PUT" && url.pathname.includes("/instructions/entries/"))
      )
        return noContent();
      return undefined;
    });
    const runtime = await fixture.prepare();
    const sessionInput = {
      ...ref,
      runtimePolicy: { kind: "opencode" as const },
      sessionScope: { kind: "repository" as const, workspaceId: "repo" },
    };
    const statuses: string[] = [];
    let preparing: ReturnType<typeof runtime.connection.sendUserMessage> | undefined;
    let sent = false;
    try {
      await runtime.connection.resumeSession(sessionInput);
      await runtime.startForwarding((signal) => {
        if (signal.type === "runtime_notice") observed.resolve();
        if (signal.type === "session_event" && signal.event.type === "session_status")
          statuses.push(signal.event.status.type);
      });
      if (activity === "input preparation") {
        deferRead = true;
        preparing = runtime.connection.sendUserMessage({
          ...sessionInput,
          systemPrompt: "Current instructions",
          parts: [{ kind: "text", text: "Prepare input" }],
        });
        await readStarted.promise;
      }
      if (activity === "execution during command preparation") deferRead = true;
      const sending = runtime.connection
        .sendUserMessage(
          {
            ...sessionInput,
            systemPrompt: "Current instructions",
            parts: [
              {
                kind: "slash_command",
                command: { id: "review", trigger: "review", title: "Review", hints: [] },
              },
            ],
          },
          { onSent: () => (sent = true) },
        )
        .catch((cause: unknown) => cause);
      if (activity === "execution during command preparation") {
        await readStarted.promise;
        fixture.channel.push({
          id: "evt_started",
          type: "session.execution.started",
          created: 20,
          durable,
          data: { sessionID: ref.externalSessionId },
        });
        fixture.channel.push({
          id: "evt_execution_observed",
          type: "tui.toast.show",
          data: { message: "Execution observed", variant: "warning" },
        });
        await observed.promise;
      }
      read.resolve(noContent());
      await preparing;
      const result = await sending;
      if (activity === "idle" || activity === "another conversation running") {
        expect(result).toEqual({ type: "command_accepted", commandName: "review" });
        expect(sent).toBe(true);
        expect(
          fixture.requests.filter(({ url }) => url.pathname.endsWith("/command")),
        ).toHaveLength(1);
      } else {
        expect(result).toBeInstanceOf(AgentSessionMessageRefusedError);
        if (!(result instanceof AgentSessionMessageRefusedError))
          throw new Error("Expected refusal");
        expect(result.cause).toBeInstanceOf(OpenCodeOperationError);
        expect(result.cause).toMatchObject({
          failure: {
            runtimeOperationFailure: {
              ...ref,
              code: "unsupported_operation",
              nextAction: expect.stringContaining("idle"),
            },
          },
        });
        expect(sent).toBe(false);
        expect(fixture.requests.some(({ url }) => url.pathname.endsWith("/command"))).toBe(false);
      }
      expect(statuses).not.toContain("idle");
    } finally {
      read.resolve(noContent());
      await Promise.allSettled([preparing]);
      await runtime.release();
    }
  });

  test.each(
    (["prompt", "compact"] as const).flatMap((submission) =>
      (
        [
          { type: "session.execution.succeeded", stop: false },
          { type: "session.execution.failed", stop: false },
          { type: "session.execution.succeeded", stop: true },
        ] as const
      ).map((terminal) => ({ ...terminal, submission })),
    ),
  )(
    "keeps queued $submission follow-ups active after prior $type until consumed or stopped (stop=$stop)",
    async ({ type, stop, submission }) => {
      let active = true;
      const inbox: SessionInboxInfo[] = [];
      const fixture = prepareFixture(({ url }) => {
        if (url.pathname === "/api/session/active")
          return response(active ? { [ref.externalSessionId]: true } : {});
        if (url.pathname.endsWith("/inbox")) return response(inbox);
        if (url.pathname.endsWith("/interrupt")) return response({ interrupted: false });
        if (!url.pathname.endsWith(`/${submission}`)) return undefined;
        const item: SessionInboxInfo = {
          id: `msg_followup_${inbox.length + 1}`,
          sessionID: ref.externalSessionId,
          ...(submission === "compact"
            ? { type: "compaction", payload: {} }
            : { type: "user", payload: { text: "Queued follow-up" } }),
          delivery: "queue",
          time: { created: 20 },
        };
        inbox.push(item);
        return response(item);
      });
      const runtime = await fixture.prepare();
      const sessionInput = {
        ...ref,
        runtimePolicy: { kind: "opencode" as const },
        sessionScope: { kind: "repository" as const, workspaceId: "repo" },
      };
      const statuses: string[] = [];
      const barriers = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
      const restored = Promise.withResolvers<OpencodeSessionRuntimeSignal>();
      let seq = 0;
      const observe = async (event: V2Event) => {
        const barrierID = `evt_barrier_${seq}`;
        const barrier = Promise.withResolvers<void>();
        barriers.set(barrierID.replace(/^evt_/, "msg_"), barrier);
        fixture.channel.push(event);
        fixture.channel.push({
          id: barrierID,
          type: "session.synthetic",
          created: 40 + seq,
          durable: { ...durable, seq: ++seq },
          data: {
            sessionID: ref.externalSessionId,
            text: "Observation barrier",
            description: "Observation barrier",
          },
        });
        await barrier.promise;
      };
      try {
        await runtime.connection.resumeSession(sessionInput);
        await runtime.startForwarding((signal) => {
          if (signal.type === "session_source") restored.resolve(signal);
          if (signal.type !== "session_event") return;
          if (signal.event.type === "session_policy_notice")
            barriers.get(signal.event.messageId!)?.resolve();
          if (signal.event.type === "session_status") statuses.push(signal.event.status.type);
          if (signal.event.type === "session_idle") statuses.push("idle");
        });
        for (let index = 0; index < 2; index++)
          await runtime.connection.sendUserMessage({
            ...sessionInput,
            parts:
              submission === "compact"
                ? [{ kind: "slash_command", command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND }]
                : [{ kind: "text", text: "Queued follow-up" }],
          });
        active = false;
        await observe({
          id: "evt_prior_terminal",
          type,
          created: 30,
          durable: { ...durable, seq: ++seq },
          data:
            type === "session.execution.failed"
              ? { sessionID: ref.externalSessionId, error: { message: "Prior turn failed" } }
              : { sessionID: ref.externalSessionId },
        });
        expect(statuses).not.toContain("idle");
        expect((await runtime.connection.readSessionSources(ref)).sources[0]).toMatchObject({
          runtimeActivity: "running",
          queuedMessages:
            submission === "compact"
              ? []
              : [{ messageId: "msg_followup_1" }, { messageId: "msg_followup_2" }],
        });
        expect(await runtime.connection.resumeSession(sessionInput)).toMatchObject({
          status: "running",
        });
        fixture.channel.push({ id: "connected-2", type: "server.connected", data: {} });
        expect(await restored.promise).toMatchObject({
          type: "session_source",
          source: { runtimeActivity: "running" },
        });
        if (stop) {
          await runtime.connection.stopSession(sessionInput);
          expect((await runtime.connection.readSessionSources(ref)).sources[0]).toMatchObject({
            runtimeActivity: "idle",
            queuedMessages:
              submission === "compact"
                ? []
                : [{ messageId: "msg_followup_1" }, { messageId: "msg_followup_2" }],
          });
          expect(statuses.at(-1)).toBe("idle");
          return;
        }
        active = true;
        await observe({
          id: "evt_followup_started",
          type: "session.execution.started",
          created: 50,
          durable: { ...durable, seq: ++seq },
          data: { sessionID: ref.externalSessionId },
        });
        inbox.shift();
        await observe({
          id: "evt_first_delivered",
          type: "session.inbox.delivered",
          created: 60,
          durable: { ...durable, seq: ++seq },
          data: { sessionID: ref.externalSessionId, inboxID: "msg_followup_1" },
        });
        active = false;
        await observe({
          id: "evt_followup_terminal",
          type: "session.execution.succeeded",
          created: 70,
          durable: { ...durable, seq: ++seq },
          data: { sessionID: ref.externalSessionId },
        });
        expect(statuses).not.toContain("idle");
        expect((await runtime.connection.readSessionSources(ref)).sources[0]).toMatchObject({
          runtimeActivity: "running",
          queuedMessages: submission === "compact" ? [] : [{ messageId: "msg_followup_2" }],
        });
        inbox.length = 0;
        await observe({
          id: "evt_second_cancelled",
          type: "session.inbox.cancelled",
          created: 80,
          durable: { ...durable, seq: ++seq },
          data: { sessionID: ref.externalSessionId, inboxID: "msg_followup_2" },
        });
        expect(statuses.at(-1)).toBe("idle");
        expect((await runtime.connection.readSessionSources(ref)).sources[0]).toMatchObject({
          runtimeActivity: "idle",
          queuedMessages: [],
        });
      } finally {
        await runtime.release();
      }
    },
  );

  test("reports a prompt as accepted when the event stream showed it before an unreadable answer", async () => {
    const submitted = Promise.withResolvers<string>();
    const answer = Promise.withResolvers<Response>();
    const shown = Promise.withResolvers<void>();
    const fixture = prepareFixture(({ url, body }) => {
      if (!url.pathname.endsWith("/prompt")) return undefined;
      submitted.resolve(z.string().parse(body.id));
      return answer.promise;
    });
    const runtime = await fixture.prepare();
    const sessionInput = {
      ...ref,
      runtimePolicy: { kind: "opencode" as const },
      sessionScope: { kind: "repository" as const, workspaceId: "repo" },
    };
    try {
      await runtime.connection.resumeSession(sessionInput);
      await runtime.startForwarding((signal) => {
        if (signal.type === "session_event" && signal.event.type === "user_message")
          shown.resolve();
      });
      const sending = runtime.connection.sendUserMessage({
        ...sessionInput,
        delivery: "new_turn",
        submissionId: "submission-early",
        parts: [{ kind: "text", text: "Early event" }],
      });
      const messageId = await submitted.promise;
      fixture.channel.push({
        id: "evt_early_enqueued",
        type: "session.inbox.enqueued",
        created: 10,
        durable,
        data: {
          sessionID: ref.externalSessionId,
          inboxID: messageId,
          item: { type: "user", payload: { text: "Early event" }, delivery: "queue" },
        },
      });
      await shown.promise;
      // An OK answer that cannot be read gives an unknown result without the earlier event.
      answer.resolve(Response.json({}));

      expect(await sending).toMatchObject({
        type: "user_message",
        messageId,
        submissionId: "submission-early",
        // The session was idle and no input waited, so the input starts the turn.
        state: "read",
      });
    } finally {
      answer.resolve(Response.json({}));
      await runtime.release();
    }
  });

  test.each(
    (["prompt", "compact"] as const).flatMap((submission) =>
      (["session.inbox.delivered", "session.inbox.cancelled"] as const).map((type) => ({
        submission,
        type,
      })),
    ),
  )("settles $type observed before the $submission receipt", async ({ type, submission }) => {
    const submitted = Promise.withResolvers<void>();
    const accepted = Promise.withResolvers<Response>();
    const consumed = Promise.withResolvers<void>();
    const completed = Promise.withResolvers<void>();
    const receiptObserved = Promise.withResolvers<void>();
    const statuses: string[] = [];
    let active = type === "session.inbox.delivered";
    let delivered = false;
    const fixture = prepareFixture(({ url }) => {
      if (url.pathname === "/api/session/active")
        return response(active ? { [ref.externalSessionId]: true } : {});
      if (delivered && submission === "prompt" && url.pathname.endsWith("/message"))
        return cursorPage([
          {
            id: "msg_followup",
            type: "user",
            text: "Verify receipt ordering",
            time: { created: 20 },
          },
        ]);
      if (!url.pathname.endsWith(`/${submission}`)) return undefined;
      submitted.resolve();
      return accepted.promise;
    });
    const runtime = await fixture.prepare();
    const sessionInput = {
      ...ref,
      runtimePolicy: { kind: "opencode" as const },
      sessionScope: { kind: "repository" as const, workspaceId: "repo" },
    };
    let sending: ReturnType<typeof runtime.connection.sendUserMessage> | undefined;
    try {
      await runtime.connection.resumeSession(sessionInput);
      await runtime.startForwarding((signal) => {
        if (signal.type === "runtime_notice") {
          if (signal.message === "Input consumed") consumed.resolve();
          if (signal.message === "Receipt observed") receiptObserved.resolve();
        }
        if (signal.type !== "session_event") return;
        if (signal.event.type === "session_status") statuses.push(signal.event.status.type);
        if (signal.event.type === "session_idle") statuses.push("idle");
        if (signal.event.type === "session_status" && signal.event.status.type === "idle")
          completed.resolve();
        if (signal.event.type === "session_idle") completed.resolve();
      });
      sending = runtime.connection.sendUserMessage({
        ...sessionInput,
        parts:
          submission === "compact"
            ? [{ kind: "slash_command", command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND }]
            : [{ kind: "text", text: "Verify receipt ordering" }],
      });
      await submitted.promise;
      fixture.channel.push({
        id: "evt_enqueued",
        type: "session.inbox.enqueued",
        created: 10,
        durable,
        data: {
          sessionID: ref.externalSessionId,
          inboxID: "msg_followup",
          item:
            submission === "compact"
              ? { type: "compaction", payload: {}, delivery: "queue" }
              : {
                  type: "user",
                  payload: { text: "Verify receipt ordering" },
                  delivery: "queue",
                },
        },
      });
      fixture.channel.push({
        id: "evt_consumed",
        type,
        created: 20,
        durable: { ...durable, seq: 2 },
        data: { sessionID: ref.externalSessionId, inboxID: "msg_followup" },
      });
      fixture.channel.push({
        id: "evt_idle_before_receipt",
        type: "session.idle",
        created: 21,
        data: { sessionID: ref.externalSessionId },
      });
      fixture.channel.push({
        id: "evt_consumption_observed",
        type: "tui.toast.show",
        data: { message: "Input consumed", variant: "warning" },
      });
      await consumed.promise;
      active = false;
      delivered = type === "session.inbox.delivered";
      accepted.resolve(
        response({
          id: "msg_followup",
          sessionID: ref.externalSessionId,
          type: submission === "compact" ? "compaction" : "user",
          payload: submission === "compact" ? {} : { text: "Verify receipt ordering" },
          delivery: "queue",
          time: { created: 10 },
        }),
      );
      await sending;
      fixture.channel.push({
        id: "evt_receipt_observed",
        type: "tui.toast.show",
        data: { message: "Receipt observed", variant: "warning" },
      });
      await receiptObserved.promise;
      expect(statuses.at(-1)).toBe("idle");
      expect((await runtime.connection.readSessionSources(ref)).sources[0]).toMatchObject({
        runtimeActivity: "idle",
        queuedMessages: [],
      });
      if (delivered)
        fixture.channel.push({
          id: "evt_completed",
          type: "session.execution.succeeded",
          created: 30,
          durable: { ...durable, seq: 3 },
          data: { sessionID: ref.externalSessionId },
        });
      await completed.promise;
    } finally {
      accepted.resolve(Response.json({ message: "Cancelled verification" }, { status: 503 }));
      await Promise.allSettled([sending]);
      await runtime.release();
    }
  });

  test.each([
    { label: "blocked native migration", migrationStatus: "required", code: "migration_blocked" },
    { label: "failed native read", migrationStatus: "completed", code: "request_failed" },
  ])("publishes a valid scoped-session fault for $label", async ({ migrationStatus, code }) => {
    const fixture = prepareFixture(({ url, method }) => {
      if (url.pathname.endsWith("/migration/v1")) return Response.json({ status: migrationStatus });
      if (method === "GET" && url.pathname === "/api/session/ses_saved")
        return Response.json({ message: "Native session read failed" }, { status: 503 });
      return undefined;
    });
    const runtime = await fixture.prepare();
    try {
      const read = await runtime.connection.readSessionSources(ref, [
        {
          ...ref,
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
        },
      ]);
      expect(read.sources).toEqual([]);
      expect(read.failures).toHaveLength(1);
      const failure = read.failures[0]!;
      const envelope = hostEventEnvelopeSchema.parse({
        channel: "openducktor://agent-session-live-event",
        payload: {
          type: "fault",
          runnerId: failure.runnerId,
          workspaceId: failure.workspaceId,
          ref: { ...ref, runtimeKind: "opencode" },
          operation: "opencode-live-session.refresh-session",
          message: failure.message,
          statusUnavailable: true,
          runtimeOperationFailure: failure.runtimeOperationFailure,
        },
      });
      expect(envelope).toMatchObject({
        payload: {
          runtimeOperationFailure: {
            code,
            runtimeKind: "opencode",
            runnerId: ref.runnerId,
            workspaceId: ref.workspaceId,
            workingDirectory: ref.workingDirectory,
            externalSessionId: ref.externalSessionId,
            nativeReason: expect.any(String),
            nextAction: expect.any(String),
          },
        },
      });
      expect(fixture.requests.every(({ method }) => method === "GET")).toBe(true);
    } finally {
      await runtime.release();
    }
  });

  test.each(["spec", "planner", "build", "qa"] as const)(
    "reattaches migrated %s conversations without instructions and installs them on the next turn",
    async (role) => {
      const fixture = prepareFixture(({ url, method }) => {
        if (url.pathname === "/api/session" && url.searchParams.get("parentID") === "ses_saved")
          return cursorPage([session({ id: "ses_child", parentID: "ses_saved" })]);
        if (url.pathname === "/api/session/ses_child")
          return response(session({ id: "ses_child", parentID: "ses_saved" }));
        if (url.pathname.endsWith("/instructions/entries")) return response([]);
        if (method === "PUT" && url.pathname.endsWith("/instructions/entries/openducktor.workflow"))
          return noContent();
        if (url.pathname.endsWith("/prompt"))
          return response({
            id: "msg_migrated",
            sessionID: ref.externalSessionId,
            type: "user",
            payload: { text: "Continue the workflow" },
            delivery: "queue",
            time: { created: 10 },
          });
        return undefined;
      });
      const runtime = await fixture.prepare();
      const sessionScope = {
        kind: "workflow" as const,
        workspaceId: "repo",
        taskId: "task-1",
        role,
      };
      const input = { ...ref, runtimePolicy: { kind: "opencode" as const }, sessionScope };
      try {
        const read = await runtime.connection.readSessionSources(ref, [input]);
        expect(read.failures).toEqual([]);
        expect(read.sources).toMatchObject([
          { externalSessionId: "ses_saved", sessionAssociation: sessionScope },
          {
            externalSessionId: "ses_child",
            parentExternalSessionId: "ses_saved",
            sessionAssociation: sessionScope,
          },
        ]);
        expect(fixture.requests.every(({ method }) => method === "GET")).toBe(true);
        // The host sends no workflow prompt when it reattaches a conversation.
        await expect(runtime.connection.resumeSession(input)).resolves.toMatchObject({
          externalSessionId: "ses_saved",
          sessionAssociation: sessionScope,
        });
        const writes = () =>
          fixture.requests
            .filter(
              ({ url, method }) => method !== "GET" && /\/(entries\/.+|prompt)$/.test(url.pathname),
            )
            .map(({ url, body }) => ({ path: url.pathname, body }));
        expect(writes()).toEqual([]);
        const systemPrompt = `Resolved ${role} workflow instructions for task-1.`;
        await expect(
          runtime.connection.sendUserMessage({
            ...input,
            delivery: "new_turn",
            systemPrompt,
            parts: [{ kind: "text", text: "Continue the workflow" }],
          }),
        ).resolves.toMatchObject({ type: "user_message" });
        expect(writes()).toEqual([
          {
            path: "/api/experimental/session/ses_saved/instructions/entries/openducktor.workflow",
            body: { value: systemPrompt },
          },
          {
            path: "/api/session/ses_saved/prompt",
            body: expect.objectContaining({ text: "Continue the workflow" }),
          },
        ]);
      } finally {
        await runtime.release();
      }
    },
  );

  test.each(["ended", "failed"] as const)(
    "restores paged context usage and updates it through native %s steps, reversion, and compaction",
    async (ending) => {
      const tokens = { input: 1000, output: 100, reasoning: 20, cache: { read: 2000, write: 50 } };
      const latest: SessionMessageInfo = {
        id: "msg_latest",
        type: "assistant",
        agent: "build",
        model: { ...model, variant: "high" },
        time: { created: 3, completed: 4 },
        content: [],
        tokens,
      };
      const fixture = prepareFixture(({ url, method }) => {
        if (method === "GET" && url.pathname === "/api/session/ses_saved")
          return response(session({ tokens: { ...tokens, input: 99999 } }));
        if (!url.pathname.endsWith("/message")) return undefined;
        return url.searchParams.has("cursor")
          ? cursorPage([
              latest,
              { id: "msg_boundary", type: "user", text: "Continue", time: { created: 4 } },
            ])
          : cursorPage(
              [
                {
                  ...latest,
                  id: "msg_old",
                  time: { created: 1 },
                  tokens: { ...tokens, input: 88888 },
                },
              ],
              "next-page",
            );
      });
      const runtime = await fixture.prepare();
      const measured = Promise.withResolvers<void>();
      const cleared = Promise.withResolvers<void>();
      const signals: OpencodeSessionRuntimeSignal[] = [];
      try {
        const readStart = fixture.requests.length;
        expect(await runtime.connection.loadContextUsage(ref)).toEqual({
          totalTokens: 3170,
          model: { providerId: "test", modelId: "test-model", variant: "high" },
        });
        expect(fixture.requests.slice(readStart).every(({ method }) => method === "GET")).toBe(
          true,
        );
        const read = await runtime.connection.readSessionSources(ref, [
          { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
        ]);
        expect(read.failures).toEqual([]);
        expect(read.sources[0]).toMatchObject({ contextUsage: { totalTokens: 3170 } });
        await runtime.startForwarding((signal) => {
          signals.push(signal);
          if (signal.type !== "context_updated") return;
          if (signal.contextUsage?.totalTokens === 88) measured.resolve();
          if (signal.contextUsage === null) cleared.resolve();
        });
        fixture.channel.push({
          id: "evt_step_started",
          created: 5,
          type: "session.step.started",
          data: {
            sessionID: ref.externalSessionId,
            assistantMessageID: "msg_live",
            started: 5,
            agent: "build",
            model,
          },
        });
        const step = {
          id: "evt_step_terminal",
          created: 6,
          durable,
          data: {
            sessionID: ref.externalSessionId,
            assistantMessageID: "msg_live",
            tokens: { input: 50, output: 10, reasoning: 5, cache: { read: 20, write: 3 } },
            cost: 0,
          },
        };
        fixture.channel.push(
          ending === "ended"
            ? { ...step, type: "session.step.ended", data: { ...step.data, finish: "stop" } }
            : {
                ...step,
                type: "session.step.failed",
                data: { ...step.data, error: { message: "Native step failed" } },
              },
        );
        await measured.promise;
        fixture.channel.push({
          id: "evt_revert_staged",
          created: 7,
          durable: { ...durable, seq: 2 },
          type: "session.revert.staged",
          data: { sessionID: ref.externalSessionId, revert: { messageID: "msg_boundary" } },
        });
        fixture.channel.push({
          id: "evt_revert_cleared",
          created: 8,
          durable: { ...durable, seq: 3 },
          type: "session.revert.cleared",
          data: { sessionID: ref.externalSessionId },
        });
        fixture.channel.push({
          id: "evt_compaction_ended",
          created: 9,
          durable: { ...durable, seq: 4 },
          type: "session.compaction.ended",
          data: {
            sessionID: ref.externalSessionId,
            reason: "manual",
            text: "Summary",
            recent: "Recent context",
          },
        });
        await cleared.promise;
        expect(
          signals
            .filter((signal) => signal.type === "context_updated")
            .map((signal) => signal.contextUsage),
        ).toEqual([
          { totalTokens: 88, model: { providerId: "test", modelId: "test-model" } },
          {
            totalTokens: 3170,
            model: { providerId: "test", modelId: "test-model", variant: "high" },
          },
          { totalTokens: 88, model: { providerId: "test", modelId: "test-model" } },
          null,
        ]);
      } finally {
        await runtime.release();
      }
    },
  );

  test.each([
    {
      label: "completed compaction",
      status: "completed" as const,
      boundary: undefined,
      expected: null,
    },
    { label: "failed compaction", status: "failed" as const, boundary: undefined, expected: 115 },
    { label: "staged revert", status: "failed" as const, boundary: "msg_recent", expected: 15 },
    {
      label: "missing revert boundary",
      status: "failed" as const,
      boundary: "msg_missing",
      expected: null,
    },
  ])("uses the TUI context boundary for $label", async ({ status, boundary, expected }) => {
    const assistant: SessionMessageInfo = {
      id: "msg_old",
      type: "assistant",
      agent: "build",
      model,
      time: { created: 1 },
      content: [],
      tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
    };
    const compaction: Extract<SessionMessageInfo, { type: "compaction" }> = {
      id: "msg_compact",
      type: "compaction",
      status,
      reason: "manual",
      summary: "",
      recent: "",
      time: { created: 3 },
    };
    if (status === "failed") compaction.error = { name: "UnknownError", message: "Cancelled" };
    const fixture = prepareFixture(({ url, method }) => {
      if (method === "GET" && url.pathname === "/api/session/ses_saved")
        return response(session(boundary ? { revert: { messageID: boundary } } : {}));
      if (url.pathname.endsWith("/message"))
        return cursorPage([
          assistant,
          {
            ...assistant,
            id: "msg_recent",
            time: { created: 2 },
            tokens: { ...assistant.tokens!, input: 110 },
          },
          compaction,
        ]);
      return undefined;
    });
    const runtime = await fixture.prepare();
    try {
      expect((await runtime.connection.loadContextUsage(ref))?.totalTokens ?? null).toBe(expected);
    } finally {
      await runtime.release();
    }
  });

  test("keeps workspace MCP bindings and source reads separate on a shared runtime", async () => {
    const roots = (["workspace-a", "workspace-b"] as const).map((workspaceId, index) => ({
      ...ref,
      workspaceId,
      workingDirectory: `/${workspaceId}/worktree`,
      externalSessionId: `ses_${index}`,
      sessionScope: { kind: "repository" as const, workspaceId },
    }));
    const resolved: string[] = [];
    const fixture = prepareFixture(
      ({ url, method }) => {
        const root = roots.find(
          (root) => url.pathname === `/api/session/${root.externalSessionId}`,
        );
        if (root && method === "GET")
          return response(
            session({ id: root.externalSessionId, location: { directory: root.workingDirectory } }),
          );
        if (url.pathname === "/api/location")
          return Response.json({
            ...location,
            directory: url.searchParams.get("location[directory]"),
          });
        return undefined;
      },
      async (workspaceId) => {
        resolved.push(workspaceId);
        return {
          command: ["odt-mcp"],
          environment: { OPENDUCKTOR_WORKSPACE_ID: workspaceId },
        };
      },
    );
    const runtime = await fixture.prepare();
    try {
      for (const root of roots) {
        const read = await runtime.connection.readSessionSources(root, [root]);
        expect(read.failures).toEqual([]);
        expect(read.sources.map((source) => source.workspaceId)).toEqual([root.workspaceId]);
      }
      expect(resolved).toEqual([]);
      expect(fixture.requests.every(({ method }) => method === "GET")).toBe(true);
      for (const root of roots) {
        await runtime.connection.resumeSession({ ...root, runtimePolicy: { kind: "opencode" } });
      }
      expect(resolved).toEqual(["workspace-a", "workspace-b"]);
      const installs = fixture.requests.filter(
        ({ url }) => url.pathname === "/api/experimental/mcp/openducktor",
      );
      expect(
        installs.map(({ url, body }) => ({
          directory: url.searchParams.get("location[directory]"),
          config: body.config,
        })),
      ).toEqual(
        roots.map((root) => ({
          directory: root.workingDirectory,
          config: {
            type: "local",
            command: ["odt-mcp"],
            environment: { OPENDUCKTOR_WORKSPACE_ID: root.sessionScope.workspaceId },
            codemode: false,
          },
        })),
      );
      expect(
        (await runtime.connection.readSessionSources(roots[0]!)).sources.map(
          (source) => source.externalSessionId,
        ),
      ).toEqual([roots[0]!.externalSessionId]);
      const foreign = { ...roots[0]!, workspaceId: "foreign" as const };
      const rejected = await runtime.connection.readSessionSources(foreign, [foreign]);
      expect(rejected.sources).toEqual([]);
      expect(rejected.failures[0]?.runtimeOperationFailure?.code).toBe("identity_mismatch");
      expect(resolved).toEqual(["workspace-a", "workspace-b"]);
      expect(
        fixture.requests.filter(({ url }) => url.pathname === "/api/experimental/mcp/openducktor"),
      ).toHaveLength(2);
    } finally {
      await runtime.release();
    }
  });

  for (const [operation, externalSessionId] of [
    ["stopSession", ref.externalSessionId],
    ["releaseSession", ref.externalSessionId],
    ["releaseSession", "ses_grandchild"],
  ] as const) {
    test(`rejects unsent input for ${externalSessionId} held by attachment when ${operation} completes`, async () => {
      const started = Promise.withResolvers<void>();
      const finishRead = Promise.withResolvers<void>();
      const target = { ...ref, externalSessionId };
      const descendants =
        externalSessionId === ref.externalSessionId
          ? []
          : [
              session({ id: "ses_child", parentID: ref.externalSessionId }),
              session({ id: "ses_grandchild", parentID: "ses_child" }),
            ];
      let deferRead = externalSessionId === ref.externalSessionId;
      const fixture = prepareFixture(({ url }) => {
        if (deferRead && url.pathname === `/api/session/${externalSessionId}/message`) {
          started.resolve();
          return finishRead.promise.then(() => cursorPage([]));
        }
        if (url.pathname.endsWith("/interrupt")) return Response.json({});
        if (url.pathname === "/api/session")
          return Response.json({
            data: descendants.filter(
              (detail) => detail.parentID === url.searchParams.get("parentID"),
            ),
            cursor: { next: null, prev: null },
          });
        const detail = descendants.find((detail) => url.pathname === `/api/session/${detail.id}`);
        if (detail) return response(detail);
        return undefined;
      });
      const runtime = await fixture.prepare();
      const roots = [
        { ...ref, sessionScope: { kind: "repository" as const, workspaceId: "repo" } },
      ];
      if (externalSessionId !== ref.externalSessionId) {
        const attached = await runtime.connection.readSessionSources(ref, roots);
        expect(attached.failures).toEqual([]);
        expect(attached.sources.map((source) => source.externalSessionId)).toContain(
          externalSessionId,
        );
        deferRead = true;
      }
      const reading = runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
      ]);
      await Promise.race([
        started.promise,
        reading.then((read) => {
          throw new Error(
            `Source read completed before attachment gate: ${JSON.stringify(read.failures)}`,
          );
        }),
      ]);
      const sending = runtime.connection.sendUserMessage({
        ...target,
        runtimePolicy: { kind: "opencode" },
        sessionScope: { kind: "repository", workspaceId: "repo" },
        parts: [{ kind: "text", text: "Keep draft" }],
      });
      void sending.catch(() => undefined);
      try {
        await runtime.connection[operation](ref);
        finishRead.resolve();
        const rejection = await sending.catch((cause: unknown) => cause);
        await reading;
        expect(
          fixture.requests.some(({ url }) => /\/(prompt|command|compact)$/.test(url.pathname)),
        ).toBe(false);
        expect(rejection).toBeInstanceOf(OpenCodeOperationError);
        expect(rejection).toMatchObject({
          message: expect.stringContaining("before this input was submitted"),
        });
        const afterCancellation = await runtime.connection.readSessionSources(ref);
        expect(afterCancellation.failures).toEqual([]);
        expect(afterCancellation.sources).toHaveLength(operation === "stopSession" ? 1 : 0);
        if (operation === "stopSession")
          expect(afterCancellation.sources[0]?.runtimeActivity).toBe("idle");
      } finally {
        finishRead.resolve();
        await runtime.release();
        await Promise.allSettled([reading, sending]);
      }
    });
  }

  test("shares an in-flight MCP install when two linked sessions attach in one directory", async () => {
    const directory = "/repo/worktree";
    const installing = Promise.withResolvers<void>();
    const finishInstall = Promise.withResolvers<Response>();
    const secondRead = Promise.withResolvers<void>();
    let nativeOverrideExists = false;
    let mcpAdds = 0;
    const fixture = prepareFixture(({ url, method }) => {
      if (url.pathname === "/api/mcp" && url.searchParams.get("location[directory]") === directory)
        return Response.json({
          location: { directory },
          data: nativeOverrideExists
            ? [{ name: "openducktor", status: { status: "connected" } }]
            : [],
        });
      if (
        url.pathname === "/api/experimental/mcp/openducktor" &&
        url.searchParams.get("location[directory]") === directory
      ) {
        mcpAdds++;
        installing.resolve();
        return finishInstall.promise.then((result) => {
          nativeOverrideExists = true;
          return result;
        });
      }
      if (method === "GET" && /^\/api\/session\/ses_worktree_[12]$/.test(url.pathname)) {
        if (url.pathname.endsWith("/ses_worktree_2")) secondRead.resolve();
        return response(session({ id: url.pathname.split("/").at(-1)!, location: { directory } }));
      }
      if (
        url.pathname === "/api/location" &&
        url.searchParams.get("location[directory]") === directory
      )
        return Response.json({ ...location, directory });
      return undefined;
    });
    const runtime = await fixture.prepare();
    const resume = (id: string) =>
      runtime.connection.resumeSession({
        ...ref,
        workingDirectory: directory,
        externalSessionId: id,
        runtimePolicy: { kind: "opencode" },
        sessionScope: { kind: "repository", workspaceId: "repo" },
      });
    try {
      const first = resume("ses_worktree_1");
      void first.catch(() => undefined);
      await installing.promise;
      let secondAdmitted = false;
      const second = resume("ses_worktree_2").then((result) => {
        secondAdmitted = true;
        return result;
      });
      void second.catch(() => undefined);
      await secondRead.promise;
      await setImmediate();
      expect(secondAdmitted).toBe(false);
      finishInstall.resolve(noContent());
      const results = await Promise.all([first, second]);
      expect(results.map((result) => result.externalSessionId)).toEqual([
        "ses_worktree_1",
        "ses_worktree_2",
      ]);
      expect(mcpAdds).toBe(1);
    } finally {
      finishInstall.resolve(noContent());
      await runtime.release();
    }
  });
  describe("text generation", () => {
    const naming = {
      runnerId: ref.runnerId,
      workspaceId: ref.workspaceId,
      model: { runtimeKind: "opencode", providerId: model.providerID, modelId: model.id },
      instructions: "Name the branch.",
      prompt: "Fix login",
    } as const;
    const generationFixture = (loaded: () => boolean) => {
      const generated: unknown[] = [];
      const fixture = prepareFixture(({ url, body }) => {
        if (url.pathname === "/api/model")
          return Response.json({
            location: { ...location, directory: url.searchParams.get("location[directory]") },
            data: loaded() ? [{ ...model, enabled: true }] : [{ ...model, enabled: false }],
          });
        if (url.pathname === "/api/experimental/generate/text") {
          generated.push(body);
          return response({ text: "fix/login" });
        }
        return undefined;
      });
      const modelReads = () =>
        fixture.requests
          .filter(({ url }) => url.pathname === "/api/model")
          .map(({ url }) => url.searchParams.get("location[directory]"));
      return { fixture, generated, modelReads };
    };
    const modelsUpdated = (id: string, directory: string): V2Event => ({
      id,
      created: 1,
      type: "model.updated",
      location: { directory },
      data: {},
    });

    test("generates at once when the global config location has the model", async () => {
      const { fixture, generated, modelReads } = generationFixture(() => true);
      const runtime = await fixture.prepare();
      try {
        expect(await runtime.connection.generateText(naming, new AbortController().signal)).toBe(
          "fix/login",
        );
        expect(modelReads()).toEqual([OPENCODE_GLOBAL_CONFIG_DIRECTORY]);
        expect(generated).toHaveLength(1);
      } finally {
        await runtime.release();
      }
    });

    test("waits until the global config location loads the model", async () => {
      let loaded = false;
      const { fixture, generated, modelReads } = generationFixture(() => loaded);
      const runtime = await fixture.prepare();
      try {
        const answer = runtime.connection.generateText(naming, new AbortController().signal);
        await setImmediate();
        loaded = true;
        // A model change of another location does not mean that the global location loaded it.
        fixture.channel.push(modelsUpdated("evt_models_repo", ref.workingDirectory));
        await setImmediate();
        expect(generated).toEqual([]);
        fixture.channel.push(modelsUpdated("evt_models_global", OPENCODE_GLOBAL_CONFIG_DIRECTORY));
        expect(await answer).toBe("fix/login");
        expect(modelReads()).toEqual([
          OPENCODE_GLOBAL_CONFIG_DIRECTORY,
          OPENCODE_GLOBAL_CONFIG_DIRECTORY,
        ]);
        expect(generated).toHaveLength(1);
      } finally {
        await runtime.release();
      }
    });

    test("stops the wait at once when the native event stream ends", async () => {
      const { fixture, generated } = generationFixture(() => false);
      const runtime = await fixture.prepare();
      try {
        const answer = runtime.connection.generateText(naming, new AbortController().signal);
        await setImmediate();
        fixture.channel.end();
        await expect(answer).rejects.toThrow("The owned runtime connection closed.");
        expect(generated).toEqual([]);
      } finally {
        await runtime.release();
      }
    });

    test("stops the wait when the caller gives up", async () => {
      const { fixture, generated } = generationFixture(() => false);
      const runtime = await fixture.prepare();
      const abort = new AbortController();
      try {
        const answer = runtime.connection.generateText(naming, abort.signal);
        await setImmediate();
        abort.abort(new Error("Naming timed out."));
        await expect(answer).rejects.toThrow("Naming timed out.");
        expect(generated).toEqual([]);
      } finally {
        await runtime.release();
      }
    });
  });

  test("installs the MCP bridge again after OpenCode shuts down the location", async () => {
    const servers = new Map<string, string>();
    let mcpAdds = 0;
    const prompts: string[] = [];
    const fixture = prepareFixture(({ url, body }) => {
      if (url.pathname === "/api/mcp")
        return Response.json({
          location: { directory: ref.workingDirectory },
          data: [...servers].map(([name, status]) => ({ name, status: { status } })),
        });
      if (url.pathname === "/api/experimental/mcp/openducktor") {
        mcpAdds++;
        servers.set("openducktor", "connected");
        return noContent();
      }
      if (url.pathname.endsWith("/instructions/entries/openducktor.workflow")) return noContent();
      if (url.pathname.endsWith("/prompt")) {
        prompts.push(String(body.text));
        return response({
          id: `msg_prompt_${prompts.length}`,
          sessionID: ref.externalSessionId,
          type: "user",
          payload: { text: body.text },
          delivery: "queue",
          time: { created: 10 },
        });
      }
      return undefined;
    });
    const runtime = await fixture.prepare();
    const input = {
      ...ref,
      runtimePolicy: { kind: "opencode" as const },
      sessionScope: { kind: "repository" as const, workspaceId: "repo" },
    };
    const send = (text: string, delivery: "new_turn" | "steer") =>
      runtime.connection.sendUserMessage({ ...input, delivery, parts: [{ kind: "text", text }] });
    const shutDown = async (id: string) => {
      fixture.channel.push({
        id,
        created: 1,
        type: "location.shutdown",
        location: { directory: ref.workingDirectory },
        data: {},
      });
      await setImmediate();
    };
    try {
      await runtime.connection.resumeSession(input);
      expect(mcpAdds).toBe(1);
      // The new services of the directory have no runtime MCP override.
      servers.clear();
      await shutDown("evt_shutdown_1");
      await send("Continue after the restart", "new_turn");
      expect(mcpAdds).toBe(2);
      expect(prompts).toEqual(["Continue after the restart"]);
      // The new services of the directory load a user server with the same name.
      servers.clear();
      servers.set("openducktor", "connected");
      await shutDown("evt_shutdown_2");
      await expect(send("Use the user server", "steer")).rejects.toThrow(
        "The native configuration already contains an MCP server named 'openducktor'.",
      );
      expect(mcpAdds).toBe(2);
      expect(prompts).toEqual(["Continue after the restart"]);
    } finally {
      await runtime.release();
    }
  });
  test("restores only authorized roots and binds MCP when the conversation resumes", async () => {
    const fixture = prepareFixture();
    const runtime = await fixture.prepare();
    try {
      expect(await runtime.connection.readSessionSources(ref, [])).toEqual({
        sources: [],
        failures: [],
      });
      expect(fixture.requests.some((request) => request.url.pathname === "/api/session")).toBe(
        false,
      );
      const sources = await runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
      ]);
      expect(fixture.requests.every(({ method }) => method === "GET")).toBe(true);
      expect(sources.failures).toEqual([]);
      expect(sources.sources.map((source) => source.externalSessionId)).toEqual(["ses_saved"]);
      expect(
        fixture.requests
          .filter((request) => request.url.pathname === "/api/session")
          .map((request) => request.url.searchParams.get("parentID")),
      ).toEqual(["ses_saved"]);
      await runtime.connection.resumeSession({
        ...ref,
        runtimePolicy: { kind: "opencode" },
        sessionScope: { kind: "repository", workspaceId: "repo" },
      });
      const mcp = fixture.requests.find(
        (request) => request.url.pathname === "/api/experimental/mcp/openducktor",
      );
      expect(mcp?.url.searchParams.get("location[directory]")).toBe("/repo");
      expect(mcp?.body).toEqual({
        config: {
          type: "local",
          command: ["odt-mcp"],
          environment: { OPENDUCKTOR_WORKSPACE_ID: "workspace-1" },
          codemode: false,
        },
      });
    } finally {
      await runtime.release();
    }
  });
  test("retains parked input and synthetic results through reconnect without resubmission", async () => {
    const parkedDisplayParts = [
      { kind: "text", text: "Keep @review parked" },
      {
        kind: "skill_mention",
        skill: {
          id: "skill_native_review",
          name: "review",
          path: "skill_native_review",
        },
        sourceText: { value: "@review", start: 5, end: 12 },
      },
    ];
    const fixture = prepareFixture(({ url }) =>
      url.pathname.endsWith("/inbox")
        ? response([
            {
              id: "msg_parked",
              sessionID: ref.externalSessionId,
              type: "user",
              payload: {
                text: "Keep @review parked",
                skills: [
                  {
                    id: "skill_native_review",
                    name: "review",
                    text: "Check the native contract.",
                    mention: { text: "@review", start: 5, end: 12 },
                  },
                ],
              },
              delivery: "prompt",
              time: { created: 8 },
            },
            {
              id: "msg_background",
              sessionID: ref.externalSessionId,
              type: "synthetic",
              payload: {
                text: '<background-result kind="shell" id="sh_background" state="completed" command="bun run test">\nNative background shell result\n</background-result>',
                description: "bun run test",
                metadata: {
                  source: "shell",
                  shellID: "sh_background",
                  state: "completed",
                  exit: 0,
                },
              },
              delivery: "steer",
              time: { created: 9 },
            },
          ])
        : undefined,
    );
    const runtime = await fixture.prepare();
    try {
      const read = await runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
      ]);
      expect(read.sources[0]?.queuedMessages).toMatchObject([
        {
          type: "user_message",
          messageId: "msg_parked",
          message: "Keep @review parked",
          state: "queued",
          parts: parkedDisplayParts,
        },
      ]);
      const settled = Promise.withResolvers<void>();
      const restored = Promise.withResolvers<void>();
      const signals: OpencodeSessionRuntimeSignal[] = [];
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (signal.type === "session_source") restored.resolve();
        if (signal.type === "session_event" && signal.event.type === "session_idle")
          settled.resolve();
      });
      fixture.channel.push({ id: "connected-2", type: "server.connected", data: {} });
      await restored.promise;
      expect(
        signals.some(
          (signal) =>
            signal.type === "session_event" &&
            signal.event.type === "session_policy_notice" &&
            signal.event.messageId === "msg_background",
        ),
      ).toBe(false);
      const delivery: V2Event = {
        id: "evt_background_delivered",
        type: "session.inbox.delivered",
        created: 10,
        durable,
        data: { sessionID: ref.externalSessionId, inboxID: "msg_background" },
      };
      fixture.channel.push(delivery);
      fixture.channel.push(delivery);
      fixture.channel.push({
        id: "evt_parked_delivered",
        type: "session.inbox.delivered",
        created: 10,
        durable: { ...durable, seq: 2 },
        data: { sessionID: ref.externalSessionId, inboxID: "msg_parked" },
      });
      fixture.channel.push({
        id: "evt_idle",
        type: "session.idle",
        created: 11,
        data: { sessionID: ref.externalSessionId },
      });
      await settled.promise;
      expect(signals).toContainEqual({
        type: "session_event",
        externalSessionId: ref.externalSessionId,
        event: {
          type: "assistant_part",
          externalSessionId: ref.externalSessionId,
          timestamp: new Date(10).toISOString(),
          part: {
            kind: "tool",
            messageId: "msg_background",
            partId: "msg_background:shell",
            callId: "msg_background",
            tool: "shell",
            toolType: "bash",
            status: "completed",
            input: { command: "bun run test" },
            output: "Native background shell result",
            resultContent: [{ kind: "text", text: "Native background shell result" }],
            endedAtMs: 10,
            metadata: {
              shellID: "sh_background",
              state: "completed",
              status: "completed",
              exit: 0,
              backgroundTaskId: "sh_background",
              backgroundTaskStatus: "completed",
            },
          },
        },
      });
      expect(
        signals.filter(
          (signal) =>
            signal.type === "session_event" &&
            signal.event.type === "assistant_part" &&
            signal.event.part.messageId === "msg_background",
        ),
      ).toHaveLength(1);
      expect(signals).toContainEqual({
        type: "session_event",
        externalSessionId: ref.externalSessionId,
        event: {
          type: "user_message",
          externalSessionId: ref.externalSessionId,
          messageId: "msg_parked",
          message: "Keep @review parked",
          parts: parkedDisplayParts,
          model: { providerId: "test", modelId: "test-model" },
          state: "read",
          timestamp: new Date(10).toISOString(),
        },
      });
      expect(fixture.requests.some(({ url }) => url.pathname.endsWith("/prompt"))).toBe(false);
    } finally {
      await runtime.release();
    }
  });
  test("releases bound descendants and keeps another workspace attached", async () => {
    const descendants = [
      session({ id: "ses_child", parentID: ref.externalSessionId }),
      session({ id: "ses_grandchild", parentID: "ses_child" }),
    ];
    const otherRef = {
      ...ref,
      workspaceId: "other",
      workingDirectory: "/other",
      externalSessionId: "ses_other",
    };
    const other = session({
      id: otherRef.externalSessionId,
      location: { directory: otherRef.workingDirectory },
    });
    const orphan = session({ id: "ses_orphan", parentID: "ses_grandchild" });
    const otherChild = session({
      id: "ses_other_child",
      parentID: other.id,
      location: other.location,
    });
    const details = [...descendants, other, orphan, otherChild];
    const fixture = prepareFixture(({ url, method }) => {
      if (
        url.pathname === "/api/location" &&
        url.searchParams.get("location[directory]") === otherRef.workingDirectory
      )
        return Response.json({ ...location, directory: otherRef.workingDirectory });
      if (url.pathname === "/api/session")
        return Response.json({
          data: descendants.filter(
            (detail) => detail.parentID === url.searchParams.get("parentID"),
          ),
          cursor: { next: null, prev: null },
        });
      const detail = details.find((detail) => url.pathname === `/api/session/${detail.id}`);
      return detail && method === "GET" ? response(detail) : undefined;
    });
    const runtime = await fixture.prepare();
    const signals: OpencodeSessionRuntimeSignal[] = [];
    const observed = Promise.withResolvers<void>();
    const roots = [{ ...ref, sessionScope: { kind: "repository" as const, workspaceId: "repo" } }];
    try {
      const attached = await runtime.connection.readSessionSources(ref, roots);
      expect(attached.failures).toEqual([]);
      expect(attached.sources.map((source) => source.externalSessionId)).toEqual([
        ref.externalSessionId,
        "ses_child",
        "ses_grandchild",
      ]);
      const otherAttached = await runtime.connection.readSessionSources(otherRef, [
        { ...otherRef, sessionScope: { kind: "repository", workspaceId: otherRef.workspaceId } },
      ]);
      expect(otherAttached.failures).toEqual([]);
      await expect(
        runtime.connection.releaseSession({ ...ref, workingDirectory: "/wrong" }),
      ).rejects.toMatchObject({
        failure: { runtimeOperationFailure: { code: "identity_mismatch" } },
      });
      const retained = await runtime.connection.readSessionSources(ref);
      expect(retained.sources.map((source) => source.externalSessionId)).toEqual(
        attached.sources.map((source) => source.externalSessionId),
      );
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (signal.type === "runtime_notice") observed.resolve();
        if (signal.type === "fault" || signal.type === "session_fault")
          observed.reject(new Error(signal.message));
      });
      await runtime.connection.releaseSession(ref);
      expect((await runtime.connection.readSessionSources(ref)).sources).toEqual([]);
      fixture.channel.push(sessionCreated(orphan));
      fixture.channel.push(sessionCreated(otherChild));
      fixture.channel.push({
        id: "release_observed",
        type: "tui.toast.show",
        data: { message: "Release observed", variant: "warning" },
      });
      await observed.promise;
      expect(
        signals.flatMap((signal) =>
          signal.type === "session_source" ? [signal.source.externalSessionId] : [],
        ),
      ).toEqual([otherChild.id]);
      expect(
        fixture.requests.some(
          ({ url, method }) => method === "DELETE" || url.pathname.endsWith("/interrupt"),
        ),
      ).toBe(false);
    } finally {
      await runtime.release();
    }
  });

  test.each(["metadata", "snapshot"] as const)(
    "ignores a child %s read that completes after root release",
    async (phase) => {
      const child = session({ id: "ses_child", parentID: ref.externalSessionId });
      const entered = Promise.withResolvers<void>();
      const continueRead = Promise.withResolvers<void>();
      const observed = Promise.withResolvers<void>();
      const fixture = prepareFixture(({ url, method }) => {
        if (url.pathname === `/api/session/${child.id}` && method === "GET") {
          if (phase === "metadata") {
            entered.resolve();
            return continueRead.promise.then(() => response(child));
          }
          return response(child);
        }
        if (phase === "snapshot" && url.pathname === `/api/session/${child.id}/message`) {
          entered.resolve();
          return continueRead.promise.then(() => cursorPage([]));
        }
        return undefined;
      });
      const runtime = await fixture.prepare();
      const signals: OpencodeSessionRuntimeSignal[] = [];
      try {
        expect(
          (
            await runtime.connection.readSessionSources(ref, [
              { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
            ])
          ).failures,
        ).toEqual([]);
        await runtime.startForwarding((signal) => {
          signals.push(signal);
          if (signal.type === "runtime_notice") observed.resolve();
          if (signal.type === "fault" || signal.type === "session_fault")
            observed.reject(new Error(signal.message));
        });
        fixture.channel.push(sessionCreated(child));
        await entered.promise;
        await runtime.connection.releaseSession(ref);
        continueRead.resolve();
        fixture.channel.push({
          id: "child_read_observed",
          type: "tui.toast.show",
          data: { message: "Child read observed", variant: "warning" },
        });
        await observed.promise;
        expect(signals.filter((signal) => signal.type !== "runtime_notice")).toEqual([]);
      } finally {
        continueRead.resolve();
        await runtime.release();
      }
    },
  );

  test.each([ref.externalSessionId, "ses_child", "ses_grandchild"])(
    "does not deliver queued input from released %s after root reattachment",
    async (externalSessionId) => {
      const descendants = [
        session({ id: "ses_child", parentID: ref.externalSessionId }),
        session({ id: "ses_grandchild", parentID: "ses_child" }),
      ];
      let inbox: SessionInboxUser[] = [
        {
          id: "msg_old_queued",
          sessionID: externalSessionId,
          type: "user",
          delivery: "queue",
          payload: { text: "Previous attachment's queued text" },
          time: { created: 3 },
        },
      ];
      const fixture = prepareFixture(({ url }) => {
        if (url.pathname.endsWith("/inbox"))
          return response(url.pathname === `/api/session/${externalSessionId}/inbox` ? inbox : []);
        if (url.pathname === "/api/session")
          return Response.json({
            data: descendants.filter(
              (detail) => detail.parentID === url.searchParams.get("parentID"),
            ),
            cursor: { next: null, prev: null },
          });
        const detail = descendants.find((detail) => url.pathname === `/api/session/${detail.id}`);
        return detail ? response(detail) : undefined;
      });
      const runtime = await fixture.prepare();
      const signals: OpencodeSessionRuntimeSignal[] = [];
      const settled = Promise.withResolvers<void>();
      const roots = [
        { ...ref, sessionScope: { kind: "repository" as const, workspaceId: "repo" } },
      ];
      try {
        const initial = await runtime.connection.readSessionSources(ref, roots);
        expect(initial.failures).toEqual([]);
        expect(
          initial.sources.find((source) => source.externalSessionId === externalSessionId)
            ?.queuedMessages,
        ).toMatchObject([{ messageId: "msg_old_queued" }]);
        await runtime.startForwarding((signal) => {
          signals.push(signal);
          if (
            signal.type === "session_event" &&
            signal.externalSessionId === externalSessionId &&
            signal.event.type === "session_idle" &&
            signal.event.timestamp === new Date(6).toISOString()
          )
            settled.resolve();
          if (signal.type === "fault" || signal.type === "session_fault")
            settled.reject(new Error(signal.message));
        });
        await runtime.connection.releaseSession(ref);
        inbox = [
          {
            id: "msg_new_queued",
            sessionID: externalSessionId,
            type: "user",
            delivery: "queue",
            payload: { text: "New attachment's queued text" },
            time: { created: 4 },
          },
        ];
        const restored = await runtime.connection.readSessionSources(ref, roots);
        expect(restored.failures).toEqual([]);
        expect(
          restored.sources.find((source) => source.externalSessionId === externalSessionId)
            ?.queuedMessages,
        ).toMatchObject([{ messageId: "msg_new_queued" }]);
        for (const [index, inboxID] of ["msg_old_queued", "msg_new_queued"].entries())
          fixture.channel.push({
            id: `evt_delivered_${index}`,
            created: 5,
            type: "session.inbox.delivered",
            durable: { ...durable, aggregateID: externalSessionId, seq: index + 1 },
            data: { sessionID: externalSessionId, inboxID },
          });
        fixture.channel.push({
          id: "evt_settled",
          created: 6,
          type: "session.idle",
          data: { sessionID: externalSessionId },
        });
        await settled.promise;
        expect(
          signals.flatMap((signal) =>
            signal.type === "session_event" && signal.event.type === "user_message"
              ? [signal.event]
              : [],
          ),
        ).toMatchObject([
          { messageId: "msg_new_queued", message: "New attachment's queued text", state: "read" },
        ]);
      } finally {
        await runtime.release();
      }
    },
  );

  test("retracts missing history and queued input and keeps buffered deliveries on reconnect", async () => {
    let reconnecting = false;
    const inbox = Promise.withResolvers<Response>();
    const snapshot = Promise.withResolvers<void>();
    const observed = Promise.withResolvers<void>();
    const settled = Promise.withResolvers<void>();
    const fixture = prepareFixture(({ url }) => {
      if (url.pathname.endsWith("/inbox") && reconnecting) return inbox.promise;
      if (!url.pathname.endsWith("/message")) return undefined;
      if (reconnecting) {
        fixture.channel.push({
          id: "evt_result_delivered",
          created: 10,
          type: "session.inbox.delivered",
          durable: { ...durable, seq: 5 },
          data: { sessionID: ref.externalSessionId, inboxID: "msg_result" },
        });
        fixture.channel.push({
          id: "evt_user_delivered",
          created: 10,
          type: "session.inbox.delivered",
          durable: { ...durable, seq: 6 },
          data: { sessionID: ref.externalSessionId, inboxID: "msg_delivered_user" },
        });
        inbox.resolve(response([]));
      }
      const messages: SessionMessageInfo[] = [backgroundLaunch()];
      if (reconnecting)
        messages.push({
          id: "msg_read_user",
          type: "user",
          text: "Already delivered",
          time: { created: 9 },
        });
      else
        messages.push(
          {
            id: "msg_reverted_user",
            type: "user",
            text: "Reverted user message",
            time: { created: 3 },
          },
          {
            id: "msg_reverted_assistant",
            type: "assistant",
            agent: "build",
            model,
            content: [{ type: "text", text: "Reverted assistant reply" }],
            time: { created: 4, completed: 5 },
          },
        );
      return cursorPage(messages);
    });
    const runtime = await fixture.prepare();
    const signals: OpencodeSessionRuntimeSignal[] = [];
    try {
      await runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
      ]);
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (signal.type === "session_source") snapshot.resolve();
        if (signal.type === "session_event" && signal.event.type === "session_idle") {
          if (signal.event.timestamp === new Date(8).toISOString()) observed.resolve();
          if (signal.event.timestamp === new Date(11).toISOString()) settled.resolve();
        }
      });
      fixture.channel.push({
        id: "evt_result_enqueued",
        created: 6,
        type: "session.inbox.enqueued",
        durable,
        data: {
          sessionID: ref.externalSessionId,
          inboxID: "msg_result",
          item: {
            type: "synthetic",
            delivery: "steer",
            payload: {
              text: "Native child result",
              metadata: { source: "subagent", childID: "ses_child", state: "completed" },
            },
          },
        },
      });
      for (const [index, item] of [
        { id: "msg_stale_user", text: "Removed natively" },
        { id: "msg_delivered_user", text: "Delivery behind the snapshot" },
        { id: "msg_read_user", text: "Already delivered" },
      ].entries())
        fixture.channel.push({
          id: `evt_${item.id}_enqueued`,
          created: 7,
          type: "session.inbox.enqueued",
          durable: { ...durable, seq: index + 2 },
          data: {
            sessionID: ref.externalSessionId,
            inboxID: item.id,
            item: { type: "user", delivery: "queue", payload: { text: item.text } },
          },
        });
      fixture.channel.push({
        id: "evt_observed",
        created: 8,
        type: "session.idle",
        data: { sessionID: ref.externalSessionId },
      });
      await observed.promise;
      reconnecting = true;
      fixture.channel.push({ id: "connected-2", type: "server.connected", data: {} });
      await snapshot.promise;
      fixture.channel.push({
        id: "evt_settled",
        created: 11,
        type: "session.idle",
        data: { sessionID: ref.externalSessionId },
      });
      await settled.promise;
      expect(signals.filter((signal) => signal.type === "fault")).toEqual([]);
      expect(signals.find((signal) => signal.type === "session_source")).toMatchObject({
        source: { queuedMessages: [] },
      });
      const retractions = signals.flatMap((signal, index) =>
        signal.type === "session_event" && signal.event.type === "transcript_retracted"
          ? [{ ...signal, event: signal.event, index }]
          : [],
      );
      expect(retractions).toMatchObject([
        {
          externalSessionId: ref.externalSessionId,
          provenance: "baseline",
        },
      ]);
      expect(retractions[0]!.event.messageIds.toSorted()).toEqual(
        [
          "msg_reverted_user",
          "msg_reverted_assistant",
          "msg_stale_user",
          "msg_delivered_user",
        ].toSorted(),
      );
      expect(retractions[0]!.index).toBeLessThan(
        signals.findIndex(
          (signal) =>
            signal.type === "session_event" &&
            signal.provenance === "baseline" &&
            signal.event.type !== "transcript_retracted",
        ),
      );
      expect(signals).toContainEqual({
        type: "session_event",
        externalSessionId: ref.externalSessionId,
        event: {
          type: "user_message",
          externalSessionId: ref.externalSessionId,
          messageId: "msg_delivered_user",
          message: "Delivery behind the snapshot",
          parts: [{ kind: "text", text: "Delivery behind the snapshot" }],
          model: { providerId: "test", modelId: "test-model" },
          state: "read",
          timestamp: new Date(10).toISOString(),
        },
      });
      expect(
        signals.filter(
          (signal) =>
            signal.type === "session_event" &&
            signal.event.type === "session_policy_notice" &&
            signal.event.messageId === "msg_result",
        ),
      ).toEqual([]);
      expect(
        signals
          .filter(
            (signal) =>
              signal.type === "session_event" &&
              signal.event.type === "assistant_part" &&
              signal.event.part.kind === "subagent",
          )
          .at(-1),
      ).toMatchObject({
        event: { part: { partId: "call_child:subagent", status: "completed", endedAtMs: 10 } },
      });
      expect(fixture.requests.some(({ url }) => url.pathname.endsWith("/prompt"))).toBe(false);
    } finally {
      inbox.resolve(response([]));
      await runtime.release();
    }
  });
  test.each([
    { label: "partial arguments", delta: '{"code":"console.', settled: false },
    { label: "valid JSON before input.ended", delta: '{"code":"console.log(42)"}', settled: false },
    { label: "completed arguments", delta: '{"code":"console.log(42)"}', settled: true },
    // The claude-agent provider ends the input with no text. `session.tool.called` brings it.
    { label: "empty arguments of a bare tool call", delta: "", settled: true },
  ])(
    "preserves tool preparation and queuing on reconnect for $label",
    async ({ delta, settled }) => {
      const message: SessionMessageInfo = {
        id: "msg_native",
        type: "assistant",
        agent: "build",
        model,
        time: { created: 2 },
        content: [
          {
            type: "tool",
            id: "call_native",
            name: "execute",
            time: { created: 3 },
            state: { status: "streaming", input: "" },
          },
        ],
      };
      let reconnecting = false;
      const fixture = prepareFixture(({ url }) => {
        if (!url.pathname.endsWith("/message")) return undefined;
        return cursorPage([
          reconnecting && settled
            ? {
                ...message,
                content: [{ ...message.content[0]!, state: { status: "streaming", input: delta } }],
              }
            : message,
        ]);
      });
      const runtime = await fixture.prepare();
      const prepared = Promise.withResolvers<void>();
      const restored = Promise.withResolvers<OpencodeSessionRuntimeSignal>();
      try {
        await runtime.connection.readSessionSources(ref, [
          { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
        ]);
        await runtime.startForwarding((signal) => {
          if (signal.type === "fault" && reconnecting) restored.reject(new Error(signal.message));
          if (
            signal.type !== "session_event" ||
            signal.event.type !== "assistant_part" ||
            signal.event.part.kind !== "tool"
          )
            return;
          if (reconnecting) restored.resolve(signal);
          else if (signal.event.part.inputStreaming === !settled) prepared.resolve();
        });
        fixture.channel.push({
          id: "evt_input_delta",
          created: 4,
          type: "session.tool.input.delta",
          data: {
            sessionID: ref.externalSessionId,
            assistantMessageID: message.id,
            id: "call_native",
            delta,
          },
        });
        if (settled)
          fixture.channel.push({
            id: "evt_input_ended",
            created: 5,
            type: "session.tool.input.ended",
            durable,
            data: {
              sessionID: ref.externalSessionId,
              assistantMessageID: message.id,
              id: "call_native",
              text: delta,
            },
          });
        await prepared.promise;
        reconnecting = true;
        fixture.channel.push({ id: "connected-2", type: "server.connected", data: {} });
        const signal = await restored.promise;
        expect(signal).toMatchObject({
          provenance: "baseline",
          event: {
            part: {
              kind: "tool",
              partId: "call_native",
              status: "pending",
              inputStreaming: !settled,
            },
          },
        });
        if (signal.type !== "session_event" || signal.event.type !== "assistant_part")
          throw new Error("Expected the restored tool event");
        expect(signal.event.part).not.toHaveProperty("startedAtMs");
        if (settled && delta)
          expect(signal.event.part).toMatchObject({ input: { code: "console.log(42)" } });
        else expect(signal.event.part).not.toHaveProperty("input");
        expect(fixture.requests.some(({ url }) => /\/(prompt|command)$/.test(url.pathname))).toBe(
          false,
        );
      } finally {
        await runtime.release();
      }
    },
  );
  test("reconciles a held reconnect snapshot with queued native starts and deltas", async () => {
    const message: SessionMessageInfo = {
      id: "msg_native",
      type: "assistant",
      agent: "build",
      model,
      time: { created: 2 },
      content: [
        { type: "text", text: "Hello" },
        {
          type: "tool",
          id: "call_native",
          name: "read",
          time: { created: 3, ran: 4 },
          state: { status: "running", input: { path: "a.txt" }, metadata: {} },
        },
      ],
    };
    let restoring = false;
    const reading = Promise.withResolvers<void>();
    const snapshot = Promise.withResolvers<Response>();
    const fixture = prepareFixture(({ url }) => {
      if (!url.pathname.endsWith("/message")) return undefined;
      if (!restoring) return cursorPage([message]);
      reading.resolve();
      return snapshot.promise;
    });
    const runtime = await fixture.prepare();
    const signals: OpencodeSessionRuntimeSignal[] = [];
    const completed = Promise.withResolvers<void>();
    try {
      await runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
      ]);
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (
          signal.type === "session_event" &&
          signal.event.type === "assistant_part" &&
          signal.event.part.kind === "tool" &&
          signal.event.part.status === "completed"
        )
          completed.resolve();
      });
      restoring = true;
      fixture.channel.push({ id: "connected-2", type: "server.connected", data: {} });
      await reading.promise;
      fixture.channel.push({
        id: "evt_text_delta",
        created: 5,
        type: "session.text.delta",
        data: {
          sessionID: ref.externalSessionId,
          assistantMessageID: message.id,
          ordinal: 0,
          delta: "Hello",
        },
      });
      fixture.channel.push({
        id: "evt_tool_start",
        created: 3,
        type: "session.tool.input.started",
        durable,
        data: {
          sessionID: ref.externalSessionId,
          assistantMessageID: message.id,
          id: "call_native",
          name: "read",
        },
      });
      fixture.channel.push({
        id: "evt_tool_called",
        created: 4,
        type: "session.tool.called",
        durable: { ...durable, seq: 2 },
        data: {
          sessionID: ref.externalSessionId,
          assistantMessageID: message.id,
          id: "call_native",
          input: { path: "a.txt" },
        },
      });
      fixture.channel.push({
        id: "evt_tool_success",
        created: 6,
        type: "session.tool.success",
        durable: { ...durable, seq: 3 },
        data: {
          sessionID: ref.externalSessionId,
          assistantMessageID: message.id,
          id: "call_native",
          content: [{ type: "text", text: "Done" }],
        },
      });
      snapshot.resolve(cursorPage([message]));
      await completed.promise;
      expect(signals.some((signal) => signal.type === "observation_reset")).toBe(true);
      const parts = signals.flatMap((signal) =>
        signal.type === "session_event" && signal.event.type === "assistant_part"
          ? [signal.event.part]
          : [],
      );
      expect(
        parts.filter((part) => part.kind === "text").every((part) => part.text === "Hello"),
      ).toBe(true);
      const lastTool = parts.filter((part) => part.kind === "tool").at(-1);
      expect(lastTool).toMatchObject({
        partId: "call_native",
        status: "completed",
        output: "Done",
      });
      expect(parts.filter((part) => part.kind === "tool" && part.status === "pending")).toEqual([]);
    } finally {
      await runtime.release();
    }
  });
  test("faults only the conversation of a native event that cannot apply, until a read", async () => {
    const other = { ...ref, externalSessionId: "ses_other" };
    const fixture = prepareFixture(({ url }) =>
      url.pathname === "/api/session/ses_other"
        ? response(session({ id: "ses_other" }))
        : undefined,
    );
    const runtime = await fixture.prepare();
    const signals: OpencodeSessionRuntimeSignal[] = [];
    const notices: string[] = [];
    const noticed = new Map<string, () => void>();
    const notice = async (message: string) => {
      const seen = new Promise<void>((resolve) => noticed.set(message, resolve));
      fixture.channel.push({
        id: `evt_${message}`,
        created: 1,
        type: "tui.toast.show",
        data: { message, variant: "warning" },
      });
      await seen;
    };
    try {
      const sessionScope = { kind: "repository" as const, workspaceId: "repo" };
      await runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope },
        { ...other, sessionScope },
      ]);
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (signal.type === "runtime_notice") {
          notices.push(signal.message);
          noticed.get(signal.message)?.();
        }
      });
      fixture.channel.push({
        id: "evt_wrong",
        created: 5,
        type: "session.moved",
        durable,
        data: {
          sessionID: ref.externalSessionId,
          projectID: "project-2",
          location: { directory: "/wrong" },
        },
      });
      await notice("after the failure");
      expect(signals.filter((signal) => signal.type === "fault")).toEqual([]);
      expect(signals.find((signal) => signal.type === "session_fault")).toMatchObject({
        externalSessionId: ref.externalSessionId,
        statusUnavailable: true,
        backgroundTrackingLost: true,
        runtimeOperationFailure: { code: "identity_mismatch" },
      });
      // The other conversation keeps its live updates, and the faulted one ignores its events.
      signals.length = 0;
      const executionStarted = (id: string, sessionID: string): V2Event => ({
        id,
        created: 6,
        type: "session.execution.started",
        durable: { aggregateID: sessionID, seq: 9, version: 1 },
        data: { sessionID },
      });
      fixture.channel.push(executionStarted("evt_other_started", other.externalSessionId));
      fixture.channel.push(executionStarted("evt_faulted_started", ref.externalSessionId));
      await notice("after the other events");
      expect(
        signals.flatMap((signal) =>
          signal.type === "session_event" && signal.event.type === "session_status"
            ? [signal.externalSessionId]
            : [],
        ),
      ).toEqual([other.externalSessionId]);
      // A read of the conversation observes it again.
      const read = await runtime.connection.readSessionSources(ref);
      expect(read.failures).toEqual([]);
      signals.length = 0;
      fixture.channel.push(executionStarted("evt_faulted_again", ref.externalSessionId));
      await notice("after the read");
      expect(
        signals.some(
          (signal) =>
            signal.type === "session_event" && signal.externalSessionId === ref.externalSessionId,
        ),
      ).toBe(true);
      expect(notices).toEqual(["after the failure", "after the other events", "after the read"]);
    } finally {
      await runtime.release();
    }
  });
  test("stops a faulted conversation at once and still removes it when OpenCode deletes it", async () => {
    const fixture = prepareFixture(({ url }) =>
      url.pathname.endsWith("/interrupt") ? Response.json({ interrupted: true }) : undefined,
    );
    const runtime = await fixture.prepare();
    const signals: OpencodeSessionRuntimeSignal[] = [];
    const faulted = Promise.withResolvers<void>();
    const removed = Promise.withResolvers<void>();
    try {
      await runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
      ]);
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (signal.type === "session_fault") faulted.resolve();
        if (signal.type === "session_removed") removed.resolve();
      });
      fixture.channel.push({
        id: "evt_wrong",
        created: 5,
        type: "session.moved",
        durable,
        data: {
          sessionID: ref.externalSessionId,
          projectID: "project-2",
          location: { directory: "/wrong" },
        },
      });
      await faulted.promise;
      // The adapter ignores the end event of the faulted conversation, so Stop cannot wait for it.
      await expect(runtime.connection.stopSession(ref)).rejects.toThrow(
        "The native conversation location does not match the verified conversation.",
      );
      fixture.channel.push({
        id: "evt_deleted",
        created: 6,
        type: "session.deleted",
        durable: { ...durable, seq: 2 },
        data: { sessionID: ref.externalSessionId },
      });
      await removed.promise;
      expect(signals.filter((signal) => signal.type === "fault")).toEqual([]);
    } finally {
      await runtime.release();
    }
  });
  test.each(["synchronous listener", "asynchronous listener"] as const)(
    "reports a failed %s once and allows its fault listener to release the runtime",
    async (failure) => {
      const fixture = prepareFixture();
      const runtime = await fixture.prepare();
      const signals: OpencodeSessionRuntimeSignal[] = [];
      await runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
      ]);
      let resolveNotice!: () => void;
      const noticed = new Promise<void>((resolve) => {
        resolveNotice = resolve;
      });
      let resolveRelease!: () => void;
      const released = new Promise<void>((resolve) => {
        resolveRelease = resolve;
      });
      await runtime.startForwarding((signal) => {
        signals.push(signal);
        if (signal.type === "runtime_notice") {
          resolveNotice();
          if (failure === "synchronous listener") throw new Error("Synchronous delivery failed");
          if (failure === "asynchronous listener")
            return Promise.reject(new Error("Asynchronous delivery failed"));
        }
        if (signal.type === "fault") {
          return runtime.release().then(resolveRelease);
        }
      });
      const warning: V2Event = {
        id: "evt_warning",
        created: 4,
        type: "tui.toast.show",
        data: { message: "Native plugin warning", variant: "warning" },
      };
      fixture.channel.push(warning);
      fixture.channel.push(warning);
      fixture.channel.push({ ...warning, id: "evt_after_failure" });
      try {
        await noticed;
        await released;
        expect(signals.filter((signal) => signal.type === "runtime_notice")).toHaveLength(1);
        expect(signals.filter((signal) => signal.type === "fault")).toHaveLength(1);
        expect(signals.at(-1)).toMatchObject({
          type: "fault",
          message: expect.stringContaining("delivery failed"),
        });
      } finally {
        await runtime.release();
      }
    },
  );
  test("rejects startup when buffered signal delivery fails", async () => {
    const fixture = prepareFixture(({ url }) =>
      url.pathname.endsWith("/prompt")
        ? response({
            id: "msg_buffered",
            sessionID: ref.externalSessionId,
            type: "user",
            payload: { text: "Verify startup" },
            delivery: "prompt",
            time: { created: 10 },
          })
        : undefined,
    );
    const runtime = await fixture.prepare();
    const signals: OpencodeSessionRuntimeSignal[] = [];
    const fault = Promise.withResolvers<void>();
    try {
      await runtime.connection.resumeSession({
        ...ref,
        runtimePolicy: { kind: "opencode" },
        sessionScope: { kind: "repository", workspaceId: "repo" },
      });
      await runtime.connection.sendUserMessage({
        ...ref,
        runtimePolicy: { kind: "opencode" },
        sessionScope: { kind: "repository", workspaceId: "repo" },
        parts: [{ kind: "text", text: "Verify startup" }],
      });
      await expect(
        runtime.startForwarding((signal) => {
          signals.push(signal);
          if (signal.type === "session_event") throw new Error("Initial delivery failed");
          if (signal.type === "fault") fault.resolve();
        }),
      ).rejects.toThrow("Initial delivery failed");
      await fault.promise;
      expect(signals.map((signal) => signal.type)).toEqual(["session_event", "fault"]);
    } finally {
      await runtime.release();
    }
  });
  test("keeps a bounded transient replay window and ignores unattached session traffic", async () => {
    const fixture = prepareFixture();
    const runtime = await fixture.prepare();
    const notices: string[] = [];
    const statuses: string[] = [];
    let observed = Promise.withResolvers<void>();
    const warning = (id: string, message: string): V2Event => ({
      id,
      created: 4,
      type: "tui.toast.show",
      data: { message, variant: "warning" },
    });
    try {
      await runtime.connection.readSessionSources(ref, [
        { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
      ]);
      await runtime.startForwarding((signal) => {
        if (signal.type === "fault") {
          observed.reject(new Error(signal.message));
        }
        if (signal.type === "runtime_notice") {
          notices.push(signal.message);
          if (
            signal.message === "Unrelated traffic complete" ||
            signal.message === "Attached traffic complete"
          )
            observed.resolve();
        }
        if (signal.type === "session_event" && signal.event.type === "session_status")
          statuses.push(signal.event.status.type);
      });
      const first = warning("evt_first", "First native notice");
      const started: V2Event = {
        id: "evt_started",
        created: 3,
        type: "session.execution.started",
        durable,
        data: { sessionID: ref.externalSessionId },
      };
      fixture.channel.push(started);
      fixture.channel.push(first);
      fixture.channel.push(first);
      for (let index = 0; index < 5_000; index++)
        fixture.channel.push({
          id: `evt_unrelated_${index}`,
          created: 4,
          type: "session.text.delta",
          data: {
            sessionID: "ses_unattached",
            assistantMessageID: "msg_unattached",
            ordinal: 0,
            delta: "x",
          },
        });
      fixture.channel.push(first);
      fixture.channel.push(warning("evt_unrelated_done", "Unrelated traffic complete"));
      await observed.promise;
      expect(notices.filter((message) => message === first.data.message)).toHaveLength(1);
      observed = Promise.withResolvers<void>();
      for (let index = 0; index < 5_000; index++)
        fixture.channel.push(warning(`evt_notice_${index}`, `Native notice ${index}`));
      fixture.channel.push(first);
      fixture.channel.push(warning("evt_notice_4999", "Native notice 4999"));
      fixture.channel.push({ ...started, id: "evt_replayed_start" });
      fixture.channel.push(warning("evt_traffic_done", "Attached traffic complete"));
      await observed.promise;
      expect(notices.filter((message) => message === first.data.message)).toHaveLength(2);
      expect(notices.filter((message) => message === "Native notice 4999")).toHaveLength(1);
      expect(statuses.filter((status) => status === "busy")).toHaveLength(1);
    } finally {
      await runtime.release();
    }
  });
  test("uses the delivered inbox identity and native delivery time", () => {
    const projector = new OpenCodeLiveMessageProjector();
    projector.apply({
      id: "evt_enqueued",
      created: 10,
      type: "session.inbox.enqueued",
      durable,
      data: {
        sessionID: ref.externalSessionId,
        inboxID: "inbox_1",
        item: { type: "user", payload: { text: "keep" }, delivery: "prompt" },
      },
    });
    const delivered = projector.apply({
      id: "evt_delivered",
      created: 20,
      type: "session.inbox.delivered",
      durable: { ...durable, seq: 2 },
      data: { sessionID: ref.externalSessionId, inboxID: "inbox_1" },
    });
    expect(delivered).toMatchObject([
      {
        type: "user_message",
        messageId: "inbox_1",
        timestamp: new Date(20).toISOString(),
        state: "read",
      },
    ]);
    expect(projectMessage(projector.messages.get("inbox_1")!)).toMatchObject({
      messageId: "inbox_1",
      timestamp: new Date(20).toISOString(),
    });
  });
  test("keeps live part IDs equal to history and does not mark deltas as final messages", () => {
    const projector = new OpenCodeLiveMessageProjector();
    projector.apply({
      id: "evt_step",
      created: 2,
      type: "session.step.started",
      durable,
      data: {
        sessionID: ref.externalSessionId,
        assistantMessageID: "msg_native",
        agent: "build",
        model,
        started: 2,
      },
    });
    projector.apply({
      id: "evt_text",
      created: 3,
      type: "session.text.started",
      durable,
      data: { sessionID: ref.externalSessionId, assistantMessageID: "msg_native", ordinal: 0 },
    });
    const events = projector.apply({
      id: "evt_delta",
      created: 4,
      type: "session.text.delta",
      data: {
        sessionID: ref.externalSessionId,
        assistantMessageID: "msg_native",
        ordinal: 0,
        delta: "Hello",
      },
    });
    expect(events.map((event) => event.type)).toEqual(["assistant_part"]);
    const history = projectMessage(projector.messages.get("msg_native")!);
    expect(history.model).toMatchObject({ profileId: "build" });
    expect(events[0]).toMatchObject({ part: history.parts[0] });
    expect(history.text).toBe("Hello");
  });
  test("uses the skill name as the preview for native skill tools", () => {
    const projector = new OpenCodeLiveMessageProjector();
    projector.seed([
      {
        id: "msg_skill",
        type: "assistant",
        agent: "build",
        model,
        time: { created: 2 },
        content: [
          {
            type: "tool",
            id: "call_skill",
            name: "skill",
            time: { created: 3, ran: 4, completed: 5 },
            state: {
              status: "completed",
              input: { id: "test-audit" },
              content: [
                {
                  type: "text",
                  text: '<skill_content name="test-audit"># Skill: test-audit</skill_content>',
                },
              ],
            },
          },
        ],
      },
    ]);
    const history = projectMessage(projector.messages.get("msg_skill")!);
    expect(history.parts).toContainEqual(
      expect.objectContaining({ kind: "tool", tool: "skill", preview: "test-audit" }),
    );
    expect(projector.snapshotEvents(ref.externalSessionId)).toContainEqual(
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({ kind: "tool", preview: "test-audit" }),
      }),
    );
  });
  test.each(["text", "reasoning", "tool.input"] as const)(
    "emits only the addressed %s content during preparation, deltas, and completion",
    (kind) => {
      const projector = new OpenCodeLiveMessageProjector();
      projector.seed([
        {
          id: "msg_native",
          type: "assistant",
          agent: "build",
          model,
          time: { created: 2 },
          content: [
            { type: "reasoning", text: "Earlier reasoning.", time: { created: 2, completed: 3 } },
            { type: "text", text: "Earlier text." },
            {
              type: "tool",
              id: "call_earlier",
              name: "read",
              time: { created: 3, ran: 4, completed: 5 },
              state: { status: "completed", input: {}, content: [{ type: "text", text: "File" }] },
            },
          ],
        },
      ]);
      const data = { sessionID: ref.externalSessionId, assistantMessageID: "msg_native" };
      const start = { id: "evt_start", created: 6, durable };
      const delta = { id: "evt_delta", created: 7 };
      const end = { id: "evt_end", created: 8, durable };
      const updates: V2Event[] =
        kind === "text"
          ? [
              { ...start, type: "session.text.started", data: { ...data, ordinal: 1 } },
              {
                ...delta,
                type: "session.text.delta",
                data: { ...data, ordinal: 1, delta: "Next text." },
              },
              {
                ...end,
                type: "session.text.ended",
                data: { ...data, ordinal: 1, text: "Next text." },
              },
            ]
          : kind === "reasoning"
            ? [
                { ...start, type: "session.reasoning.started", data: { ...data, ordinal: 1 } },
                {
                  ...delta,
                  type: "session.reasoning.delta",
                  data: { ...data, ordinal: 1, delta: "Next reasoning." },
                },
                {
                  ...end,
                  type: "session.reasoning.ended",
                  data: { ...data, ordinal: 1, text: "Next reasoning." },
                },
              ]
            : [
                {
                  ...start,
                  type: "session.tool.input.started",
                  data: { ...data, id: "call_next", name: "subagent" },
                },
                {
                  ...delta,
                  type: "session.tool.input.delta",
                  data: { ...data, id: "call_next", delta: '{"agent":"research"}' },
                },
                {
                  ...end,
                  type: "session.tool.input.ended",
                  data: { ...data, id: "call_next", text: '{"agent":"research"}' },
                },
              ];
      const partIds = kind === "tool.input" ? ["call_next:subagent"] : [`msg_native:${kind}:1`];
      for (const [index, update] of updates.entries()) {
        const events = projector.apply(update);
        expect(events.map((event) => event.type)).toEqual(partIds.map(() => "assistant_part"));
        expect(events.map((event) => event.type === "assistant_part" && event.part.partId)).toEqual(
          partIds,
        );
        expect(events[0]).toMatchObject({
          timestamp: new Date(2).toISOString(),
          part:
            kind === "tool.input"
              ? { kind: "subagent", status: "pending" }
              : {
                  text: index === 0 ? "" : `Next ${kind}.`,
                  completed: kind === "reasoning" && index === 2,
                },
        });
        if (kind === "tool.input" && index === 2)
          expect(events[0]).toMatchObject({ part: { agent: "research" } });
      }
      const restored = projector.snapshotEvents(ref.externalSessionId);
      expect(restored.map((event) => event.type === "assistant_part" && event.part.partId)).toEqual(
        ["msg_native:reasoning:0", "msg_native:text:0", "call_earlier", ...partIds],
      );
      expect(restored.slice(0, 3)).toMatchObject([
        { part: { text: "Earlier reasoning.", completed: true } },
        { part: { text: "Earlier text." } },
        { part: { status: "completed", output: "File" } },
      ]);
    },
  );
  test.each(["tool-calls", "stop"])(
    "uses native %s finality consistently in live output and hydrated history",
    (finish) => {
      const projector = new OpenCodeLiveMessageProjector();
      projector.seed([
        {
          id: "msg_native",
          type: "assistant",
          agent: "build",
          model,
          time: { created: 2 },
          content: [
            { type: "reasoning", text: "Source review.", time: { created: 2, completed: 3 } },
            { type: "text", text: "Checking the source." },
          ],
        },
      ]);
      const events = projector.apply({
        id: "evt_end",
        type: "session.step.ended",
        created: 5,
        durable,
        data: {
          sessionID: ref.externalSessionId,
          assistantMessageID: "msg_native",
          finish,
          cost: 0,
          tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      });
      expect(events.filter((event) => event.type === "assistant_message")).toHaveLength(
        finish === "stop" ? 1 : 0,
      );
      expect(
        events.flatMap((event) => (event.type === "assistant_part" ? [event.part.partId] : [])),
      ).toEqual(["msg_native:reasoning:0", "msg_native:text:0", "msg_native:finish"]);
      const history = projectMessage(projector.messages.get("msg_native")!);
      expect(history.model).toMatchObject({ profileId: "build" });
      if (finish === "stop")
        expect(events).toContainEqual(
          expect.objectContaining({ type: "assistant_message", model: history.model }),
        );
      expect(history.parts).toContainEqual(
        expect.objectContaining({ kind: "step", phase: "finish", reason: finish }),
      );
    },
  );
  test.each(["aborted", "provider.error"])(
    "classifies native %s steps by type in live output and history",
    (type) => {
      const projector = new OpenCodeLiveMessageProjector();
      projector.seed([
        {
          id: "msg_native",
          type: "assistant",
          agent: "build",
          model,
          time: { created: 10 },
          content: [
            {
              type: "tool",
              id: "call_question",
              name: "question",
              time: { created: 11, ran: 12 },
              state: { status: "running", input: { questions: [] }, metadata: {} },
            },
          ],
        },
      ]);
      projector.apply({
        id: "evt_tool_failed",
        type: "session.tool.failed",
        created: 20,
        durable,
        data: {
          sessionID: ref.externalSessionId,
          assistantMessageID: "msg_native",
          id: "call_question",
          error: { type, message: "Tool execution interrupted" },
        },
      });
      const events = projector.apply({
        id: "evt_step_failed",
        type: "session.step.failed",
        created: 21,
        durable,
        data: {
          sessionID: ref.externalSessionId,
          assistantMessageID: "msg_native",
          error: { type, message: "Step interrupted" },
        },
      });
      const history = projectMessages([...projector.messages.values()]);
      expect(history[0]?.parts).toContainEqual(
        expect.objectContaining({
          kind: "tool",
          status: "error",
          error: "Tool execution interrupted",
        }),
      );
      expect(events.filter((event) => event.type === "turn_error")).toHaveLength(
        type === "aborted" ? 0 : 1,
      );
      expect(history[0]?.error).toBe(type === "aborted" ? undefined : "Step interrupted");
    },
  );
  test.each([
    {
      event: {
        id: "evt_terminal",
        type: "session.execution.succeeded",
        created: 40,
        durable,
        data: { sessionID: ref.externalSessionId },
      } satisfies V2Event,
      outcome: "succeeded",
      notice: "Turn completed.",
    },
    {
      event: {
        id: "evt_terminal",
        type: "session.execution.failed",
        created: 40,
        durable,
        data: { sessionID: ref.externalSessionId, error: { message: "Provider failed" } },
      } satisfies V2Event,
      outcome: "failed",
      notice: "Provider failed",
    },
    {
      event: {
        id: "evt_terminal",
        type: "session.execution.interrupted",
        created: 40,
        durable,
        data: { sessionID: ref.externalSessionId, reason: "user" },
      } satisfies V2Event,
      outcome: "interrupted",
      notice: "Turn interrupted.",
    },
  ])(
    "keeps terminal state and a single native notice for $outcome",
    ({ event, outcome, notice }) => {
      const projector = new OpenCodeLiveMessageProjector();
      const events = projector.apply(event);
      // The live `turn_error` of a failed execution is its only notice.
      expect(events.filter((item) => item.type === "session_policy_notice")).toEqual([]);
      const expectedHistory: AgentSessionHistoryMessage[] =
        outcome === "succeeded"
          ? []
          : [
              {
                messageId: "msg_terminal",
                timestamp: new Date(40).toISOString(),
                role: "system",
                text: notice,
                parts: [],
              },
            ];
      if (outcome === "interrupted")
        expectedHistory[0]!.notice = {
          tone: "cancelled",
          reason: "session_interrupted",
          title: "Interrupted",
        };
      // History shows the error of a failed turn that no reply shows.
      if (outcome === "failed")
        expectedHistory[0]!.notice = {
          tone: "error",
          reason: "session_error",
          title: "Turn failed",
        };
      expect(projectMessages([...projector.messages.values()])).toEqual(expectedHistory);
      const idle = events.find((item) => item.type === "session_idle");
      expect(idle).toMatchObject({
        type: "session_idle",
        externalSessionId: ref.externalSessionId,
        timestamp: new Date(40).toISOString(),
      });
      expect(idle?.turnOutcome).toBe(outcome === "succeeded" ? "completed" : outcome);
      if (outcome === "interrupted")
        expect(idle).toMatchObject({
          interruption: { messageId: "msg_terminal", message: notice },
        });
      // The live notice has the ID of the history record, so a history merge keeps one notice.
      // A reconnect gives the same notice in its baseline.
      if (outcome === "failed")
        for (const replayed of [events, projector.snapshotEvents(ref.externalSessionId)])
          expect(replayed.filter((item) => item.type === "turn_error")).toEqual([
            expect.objectContaining({ messageId: "msg_terminal", message: "Provider failed" }),
          ]);
    },
  );
  test("ends the run of a native shutdown interruption but keeps its turn resumable without a notice", () => {
    const projector = new OpenCodeLiveMessageProjector();
    expect(
      projector.apply({
        id: "evt_shutdown",
        type: "session.execution.interrupted",
        created: 40,
        durable,
        data: { sessionID: ref.externalSessionId, reason: "shutdown" },
      }),
    ).toEqual([
      {
        type: "session_status",
        externalSessionId: ref.externalSessionId,
        timestamp: new Date(40).toISOString(),
        status: { type: "idle" },
      },
    ]);
    expect([...projector.messages.values()]).toEqual([]);
  });
  test("retains native profile selection without adding a chat notice", () => {
    const projector = new OpenCodeLiveMessageProjector();
    expect(
      projector.apply({
        id: "evt_profile",
        type: "session.agent.selected",
        created: 3,
        durable,
        data: { sessionID: ref.externalSessionId, agent: "build" },
      }),
    ).toEqual([]);
    expect(projector.messages.get("msg_profile")).toMatchObject({
      type: "agent-switched",
      agent: "build",
    });
    expect(projectMessages([...projector.messages.values()])).toEqual([]);
  });
  test("preserves tool preparation and execution timing in live events and history", () => {
    const projector = new OpenCodeLiveMessageProjector();
    projector.seed([
      {
        id: "msg_native",
        type: "assistant",
        agent: "build",
        model,
        time: { created: 2 },
        content: [
          { type: "reasoning", text: "Prepare the plan.", time: { created: 2, completed: 3 } },
        ],
      },
    ]);
    const started = projector.apply({
      id: "evt_input",
      type: "session.tool.input.started",
      created: 3,
      durable,
      data: {
        sessionID: ref.externalSessionId,
        assistantMessageID: "msg_native",
        id: "call_plan",
        name: "openducktor_odt_set_plan",
      },
    });
    const preparing = projectMessage(projector.messages.get("msg_native")!).parts[1]!;
    expect(preparing).toMatchObject({ kind: "tool", status: "pending", inputStreaming: true });
    expect(preparing).not.toHaveProperty("startedAtMs");
    expect(started[0]).toMatchObject({ part: preparing });

    const inputText = JSON.stringify({ taskId: "task-1", markdown: "# Plan" });
    const delta = projector.apply({
      id: "evt_delta",
      type: "session.tool.input.delta",
      created: 4,
      data: {
        sessionID: ref.externalSessionId,
        assistantMessageID: "msg_native",
        id: "call_plan",
        delta: inputText.slice(0, 10),
      },
    });
    expect(delta[0]).toMatchObject({ part: { inputStreaming: true, status: "pending" } });
    const ended = projector.apply({
      id: "evt_ended",
      type: "session.tool.input.ended",
      created: 5,
      durable,
      data: {
        sessionID: ref.externalSessionId,
        assistantMessageID: "msg_native",
        id: "call_plan",
        text: inputText,
      },
    });
    const queued = projectMessage(projector.messages.get("msg_native")!).parts[1]!;
    expect(queued).toMatchObject({
      status: "pending",
      inputStreaming: false,
      input: { taskId: "task-1", markdown: "# Plan" },
    });
    expect(queued).not.toHaveProperty("startedAtMs");
    expect(ended[0]).toMatchObject({ part: queued });

    for (const event of [
      {
        id: "evt_called",
        type: "session.tool.called",
        created: 50,
        durable,
        data: {
          sessionID: ref.externalSessionId,
          assistantMessageID: "msg_native",
          id: "call_plan",
          input: { taskId: "task-1", markdown: "# Plan" },
          executed: false,
        },
      },
      {
        id: "evt_success",
        type: "session.tool.success",
        created: 60,
        durable,
        data: {
          sessionID: ref.externalSessionId,
          assistantMessageID: "msg_native",
          id: "call_plan",
          content: [{ type: "text", text: "Plan saved" }],
          executed: false,
        },
      },
    ] satisfies V2Event[]) {
      const events = projector.apply(event);
      const part = projectMessage(projector.messages.get("msg_native")!).parts[1]!;
      expect(part).not.toHaveProperty("inputStreaming");
      expect(part).toMatchObject({
        startedAtMs: 50,
        input: { taskId: "task-1", markdown: "# Plan" },
      });
      expect(events).toMatchObject([
        { part: { kind: "reasoning", text: "Prepare the plan.", completed: true } },
        { part },
      ]);
    }
    expect(projectMessage(projector.messages.get("msg_native")!).parts[1]).toMatchObject({
      status: "completed",
      endedAtMs: 60,
    });
  });

  test("keeps native instruction updates out of live events and history", () => {
    const projector = new OpenCodeLiveMessageProjector();
    const text = "The Code Mode tool catalog has changed.\nNew tools are available.";
    const events = projector.apply({
      id: "evt_instructions",
      type: "session.instructions.updated",
      created: 3,
      durable: { ...durable, version: 2 },
      data: { sessionID: ref.externalSessionId, delta: { "core/codemode": "Tool catalog" }, text },
    });
    expect(events).toEqual([]);
    expect(projectMessages([...projector.messages.values()])).toEqual([]);
  });

  test("measures the whole native turn across tool steps in live events and history", () => {
    const projector = new OpenCodeLiveMessageProjector();
    projector.seed([
      {
        id: "msg_previous",
        type: "assistant",
        agent: "build",
        model,
        time: { created: 1, completed: 3 },
        finish: "stop",
        content: [],
      },
      { id: "msg_idle", type: "idle", time: { created: 4 }, outcome: "succeeded" },
      {
        id: "msg_tool_step",
        type: "assistant",
        agent: "build",
        model,
        time: { created: 10, completed: 20 },
        finish: "tool-calls",
        content: [],
      },
      {
        id: "msg_final",
        type: "assistant",
        agent: "build",
        model,
        time: { created: 25 },
        content: [{ type: "text", text: "Plan saved." }],
      },
    ]);
    const events = projector.apply({
      id: "evt_end",
      type: "session.step.ended",
      created: 40,
      durable,
      data: {
        sessionID: ref.externalSessionId,
        assistantMessageID: "msg_final",
        finish: "stop",
        cost: 0,
        tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    });
    expect(events.find((event) => event.type === "assistant_message")).toMatchObject({
      timestamp: new Date(40).toISOString(),
      durationMs: 30,
    });
    expect(events.find((event) => event.type === "assistant_part")?.timestamp).toBe(
      new Date(25).toISOString(),
    );
    const history = projectMessages([...projector.messages.values()]);
    expect(history.find((message) => message.messageId === "msg_final")).toMatchObject({
      durationMs: 30,
    });
    expect(history.find((message) => message.messageId === "msg_tool_step")).not.toHaveProperty(
      "durationMs",
    );
  });

  test("shows only the native compaction text under the native input ID in live events and history", () => {
    // OpenCode 2.0 sends `recent` on compaction events and messages. The projection must ignore it.
    const projector = new OpenCodeLiveMessageProjector();
    const start = projector.apply({
      id: "evt_compact_start",
      created: 4,
      type: "session.compaction.started",
      durable,
      data: {
        sessionID: ref.externalSessionId,
        inputID: "msg_compact",
        reason: "manual",
        recent: "Recent",
      },
    });
    expect(start).toMatchObject([{ type: "session_compaction_started", messageId: "msg_compact" }]);
    expect(projectMessage(projector.messages.get("msg_compact")!)).toMatchObject({
      messageId: "msg_compact",
      text: "Session compaction is running.",
      notice: { reason: "session_compacted", compactionStatus: "running" },
    });
    const end = projector.apply({
      id: "evt_compact_end",
      created: 5,
      type: "session.compaction.ended",
      durable: { ...durable, seq: 2 },
      data: {
        sessionID: ref.externalSessionId,
        reason: "manual",
        text: "Summary",
        recent: "Recent",
      },
    });
    expect(start).toMatchObject([{ type: "session_compaction_started", messageId: "msg_compact" }]);
    expect(end).toMatchObject([
      {
        type: "session_compacted",
        messageId: "msg_compact",
        message: "Summary",
        summary: "Summary",
      },
    ]);
    expect([...projector.messages.keys()]).toEqual(["msg_compact"]);
    expect(projectMessage(projector.messages.get("msg_compact")!)).toMatchObject({
      messageId: "msg_compact",
      text: "Summary",
      notice: {
        reason: "session_compacted",
        compactionStatus: "completed",
        summary: "Summary",
      },
    });
    const saved: Extract<SessionMessageInfo, { type: "compaction" }> = {
      id: "msg_compact_saved",
      type: "compaction",
      status: "completed",
      reason: "auto",
      summary: "Saved summary",
      recent: "Saved recent context",
      time: { created: 6 },
    };
    expect(projector.projectHistory([saved])).toMatchObject([
      {
        messageId: "msg_compact_saved",
        text: "Saved summary",
        notice: {
          reason: "session_compacted",
          compactionStatus: "completed",
          summary: "Saved summary",
        },
      },
    ]);
  });
  test("retains open text and tool progress when native snapshots omit ephemeral updates", () => {
    const projector = new OpenCodeLiveMessageProjector();
    const snapshot: SessionMessageInfo = {
      id: "msg_native",
      type: "assistant",
      time: { created: 2 },
      agent: "build",
      model,
      content: [
        { type: "text", text: "" },
        {
          type: "tool",
          id: "call_native",
          name: "read",
          time: { created: 2, ran: 3 },
          state: { status: "running", input: {}, metadata: {} },
        },
      ],
    };
    projector.seed([snapshot]);
    projector.apply({
      id: "evt_delta",
      created: 3,
      type: "session.text.delta",
      data: {
        sessionID: ref.externalSessionId,
        assistantMessageID: snapshot.id,
        ordinal: 0,
        delta: "Hello",
      },
    });
    projector.apply({
      id: "evt_progress",
      created: 4,
      type: "session.tool.progress",
      data: {
        sessionID: ref.externalSessionId,
        assistantMessageID: snapshot.id,
        id: "call_native",
        metadata: { title: "Opening file" },
      },
    });
    projector.seed([snapshot]);
    const events = projector.apply({
      id: "evt_delta_next",
      created: 5,
      type: "session.text.delta",
      data: {
        sessionID: ref.externalSessionId,
        assistantMessageID: snapshot.id,
        ordinal: 0,
        delta: " world",
      },
    });
    expect(events).toMatchObject([{ part: { kind: "text", text: "Hello world" } }]);
    expect(events).toHaveLength(1);
    expect(projector.snapshotEvents(ref.externalSessionId)).toMatchObject([
      { part: { kind: "text", text: "Hello world" } },
      { part: { kind: "tool", status: "running", metadata: { title: "Opening file" } } },
    ]);
  });
  test("cancels an owned source read before release waits for observation", async () => {
    const started = Promise.withResolvers<void>();
    let aborted = false;
    const fixture = prepareFixture(({ url, signal }) => {
      if (!url.pathname.endsWith("/message")) return undefined;
      return new Promise<Response>((_resolve, reject) => {
        if (!signal) throw new Error("Expected runtime-owned cancellation");
        started.resolve();
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    });
    const runtime = await fixture.prepare();
    const reading = runtime.connection.readSessionSources(ref, [
      { ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } },
    ]);
    await started.promise;
    await runtime.release();
    expect(aborted).toBe(true);
    expect((await reading).failures).toHaveLength(1);
  });
});

describe("OpenCode V2 message delivery while the agent works", () => {
  test("refuses a new turn while an earlier message waits, and steers without a model change", async () => {
    const fixture = prepareFixture(({ url, method, body }) => {
      if (method === "POST" && url.pathname.endsWith("/model")) return noContent();
      if (!url.pathname.endsWith("/prompt")) return undefined;
      return response({
        id: body.id,
        sessionID: ref.externalSessionId,
        type: "user",
        payload: { text: body.text },
        delivery: body.delivery,
        time: { created: 20 },
      });
    });
    const runtime = await fixture.prepare();
    const sessionInput = {
      ...ref,
      runtimePolicy: { kind: "opencode" as const },
      sessionScope: { kind: "repository" as const, workspaceId: "repo" },
    };
    try {
      await runtime.connection.resumeSession(sessionInput);
      await runtime.connection.sendUserMessage({
        ...sessionInput,
        delivery: "new_turn",
        parts: [{ kind: "text", text: "First" }],
      });
      // OpenCode has not delivered the first message yet, so the session still works.
      const refused = await runtime.connection
        .sendUserMessage({
          ...sessionInput,
          delivery: "new_turn",
          parts: [{ kind: "text", text: "Second" }],
        })
        .then(
          () => null,
          (cause: unknown) => cause,
        );
      expect(refused).toBeInstanceOf(AgentSessionTurnActiveError);
      fixture.requests.length = 0;
      await runtime.connection.sendUserMessage({
        ...sessionInput,
        delivery: "steer",
        model: { providerId: "openai", modelId: "gpt-5" },
        parts: [{ kind: "text", text: "Steer" }],
      });
      // The running turn keeps its model, so the steer does not switch it.
      expect(fixture.requests.some(({ url }) => url.pathname.endsWith("/model"))).toBe(false);
      expect(
        fixture.requests.find(({ url }) => url.pathname.endsWith("/prompt"))?.body,
      ).toMatchObject({ delivery: "steer", text: "Steer" });
    } finally {
      await runtime.release();
    }
  });

  test("redacts profile secrets from native error notices in live events and history while keeping normal conversation text", () => {
    const secret = "opencode-secret-token-42";
    const redact = (text: string) => text.replaceAll(secret, "[REDACTED]");
    const projector = new OpenCodeLiveMessageProjector(false, redact);

    const failedEvents = projector.apply({
      id: "evt_failed_turn",
      type: "session.execution.failed",
      created: 40,
      durable,
      data: {
        sessionID: ref.externalSessionId,
        error: { type: "provider.error", message: `Provider rejected ${secret}` },
      },
    });
    expect(failedEvents.filter((event) => event.type === "turn_error")).toEqual([
      expect.objectContaining({
        messageId: "msg_failed_turn",
        message: "Provider rejected [REDACTED]",
      }),
    ]);

    const retryEvents = projector.apply({
      id: "evt_retry",
      type: "session.status",
      created: 41,
      durable,
      data: {
        sessionID: ref.externalSessionId,
        status: { type: "retry", attempt: 1, message: `Retry with ${secret}`, next: 100 },
      },
    });
    expect(retryEvents).toEqual([
      expect.objectContaining({
        type: "session_status",
        status: expect.objectContaining({
          type: "retry",
          message: "Retry with [REDACTED]",
        }),
      }),
    ]);

    const history = projector.projectHistory([
      {
        id: "msg_assistant",
        type: "assistant",
        model: { providerID: "openai", id: "gpt-5" },
        agent: "build",
        content: [{ type: "text", text: `Model output mentioning ${secret}` }],
        error: { type: "provider.error", message: `Auth header ${secret}` },
        time: { created: 30, completed: 35 },
      },
      {
        id: "msg_compaction",
        type: "compaction",
        status: "failed",
        error: { type: "provider.error", message: `Compaction failed for ${secret}` },
        time: { created: 36 },
      },
      {
        id: "msg_idle_after_reply",
        type: "idle",
        outcome: "succeeded",
        time: { created: 37 },
      },
      ...projector.messages.values(),
    ]);

    expect(history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          messageId: "msg_assistant",
          role: "assistant",
          text: `Model output mentioning ${secret}`,
          error: "Auth header [REDACTED]",
        }),
        expect.objectContaining({
          messageId: "msg_compaction",
          role: "system",
          text: "Compaction failed for [REDACTED]",
          notice: expect.objectContaining({ tone: "error" }),
        }),
        expect.objectContaining({
          messageId: "msg_failed_turn",
          role: "system",
          text: "Provider rejected [REDACTED]",
          notice: expect.objectContaining({ tone: "error" }),
        }),
      ]),
    );
  });

  test("redacts profile secrets from structured migration faults", async () => {
    const secret = "opencode-migration-secret-88";
    const fixture = prepareFixture(({ url }) =>
      url.pathname.endsWith("/migration/v1")
        ? Response.json({ status: "error", error: `SQLite migration failed with ${secret}` })
        : undefined,
    );
    const runtime = await fixture.prepare({
      redact: (text) => text.replaceAll(secret, "[REDACTED]"),
    });
    try {
      const failure = await runtime.queries
        .loadSessionHistory({ ...ref, sessionScope: { kind: "repository", workspaceId: "repo" } })
        .then(
          () => null,
          (cause: unknown) => cause,
        );
      expect(failure).toBeInstanceOf(OpenCodeOperationError);
      if (failure instanceof OpenCodeOperationError) {
        expect(failure.message).toContain("[REDACTED]");
        expect(failure.message).not.toContain(secret);
        expect(failure.failure.runtimeOperationFailure).toMatchObject({
          code: "migration_blocked",
          nativeReason: "SQLite migration failed with [REDACTED]",
          migration: { status: "error", error: "SQLite migration failed with [REDACTED]" },
        });
        expect(JSON.stringify(failure.failure)).not.toContain(secret);
      }
    } finally {
      await runtime.release();
    }
  });
});

describe("OpenCode V2 partial reads", () => {
  const sessionScope = { kind: "repository" as const, workspaceId: "repo" };
  const root = (externalSessionId: string) => ({ ...ref, externalSessionId, sessionScope });
  const turnOf = (id: string) => ({
    reads: (linked: { externalSessionId: string }) => linked.externalSessionId === id,
    read: new Set<string>(),
    failed: new Set<string>(),
    refreshStartedAt: Infinity,
    onStart: () => undefined,
  });
  const prepare = async () => {
    const fixture = prepareFixture(({ url, method }) => {
      const id = /^\/api\/session\/(ses_[abc])$/.exec(url.pathname)?.[1];
      return method === "GET" && id ? response(session({ id })) : undefined;
    });
    return fixture.prepare();
  };
  const ids = (sessions: readonly { externalSessionId: string }[] = []) =>
    sessions.map(({ externalSessionId }) => externalSessionId);

  test("reads the picked conversations, and names the linked ones that it left out", async () => {
    const runtime = await prepare();
    try {
      const { readSessionSources } = runtime.connection;
      const roots = ["ses_a", "ses_b", "ses_c"].map(root);
      const first = await readSessionSources(ref, roots, turnOf("ses_b"));
      expect(ids(first.sources)).toEqual(["ses_b"]);
      expect(ids(first.unread)).toEqual(["ses_a", "ses_c"]);
      // A later turn uses the saved links.
      const second = await readSessionSources(ref);
      expect(ids(second.sources)).toEqual(["ses_a", "ses_b", "ses_c"]);
      expect(second.unread).toBeUndefined();
    } finally {
      await runtime.release();
    }
  });

  test("does not read a conversation that was released before its turn", async () => {
    const runtime = await prepare();
    try {
      const { readSessionSources, releaseSession } = runtime.connection;
      await readSessionSources(ref, ["ses_a", "ses_b"].map(root));
      await releaseSession(root("ses_b"));
      const read = await readSessionSources(ref, undefined, turnOf("ses_b"));
      expect(read.sources).toEqual([]);
      expect(ids(read.unread)).toEqual(["ses_a"]);
    } finally {
      await runtime.release();
    }
  });
});
