import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  isSessionNotFoundError,
  type SessionInfo,
  type SessionTransferData,
} from "@opencode/client";
import { odtPublishHtmlResultSchema } from "@openducktor/contracts";
import {
  extractSavedBrowserScreenshotUrls,
  type NativeContent,
  type NativeRef,
  type RuntimeSessionTransferPort,
} from "@openducktor/core";
import { z } from "zod";
import type { OpenCodeRequester } from "./opencode-client";
import { readOpenCodeGoal } from "./opencode-goals";
import { readMessages } from "./opencode-message-projection";

const member = (info: SessionInfo) => ({
  externalSessionId: info.id,
  workingDirectory: info.location.directory,
  parentId: info.parentID ?? null,
  model: info.model
    ? {
        providerId: info.model.providerID,
        modelId: info.model.id,
        ...(info.model.variant && { variant: info.model.variant }),
      }
    : null,
});

const assets = (messages: SessionTransferData["messages"]) => {
  const found = new Map<string, NativeContent["assets"][number]>();
  const visit = (item: z.JSONType) => {
    const text = z.string().safeParse(item);
    if (text.success) {
      const value = text.data;
      for (const url of extractSavedBrowserScreenshotUrls(value)) {
        const id = new URL(url).pathname.split("/").pop();
        if (id) found.set(id, { kind: "screenshot", id });
      }
      if (value.trimStart().startsWith("{") && value.includes("htmlPreview")) {
        let json: unknown;
        try {
          json = JSON.parse(value);
        } catch {
          return;
        }
        const preview = odtPublishHtmlResultSchema.safeParse(json);
        if (preview.success) {
          const id = preview.data.htmlPreview.previewId;
          found.set(id, { kind: "preview", id });
        }
      }
    } else if (item instanceof Object) for (const child of Object.values(item)) visit(child);
  };
  for (const message of messages)
    if (message.type === "assistant")
      for (const part of message.content) {
        if (part.type !== "tool" || part.state.status !== "completed") continue;
        for (const result of part.state.content) if (result.type === "text") visit(result.text);
        if (part.state.metadata?.toolCalls) visit(part.state.metadata.toolCalls);
      }
  return [...found.values()];
};

function describe({ info, messages }: SessionTransferData): NativeContent {
  const identity = {
    id: info.id,
    parent: info.parentID,
    fork: info.fork,
    title: info.title,
    agent: info.agent,
    metadata: info.metadata,
    permissions: info.permissions,
    created: info.time.created,
    archived: info.time.archived,
    messages,
  };
  const digest = createHash("sha256")
    .update(
      JSON.stringify(identity, (_key, value: z.JSONType) =>
        value instanceof Object && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            )
          : value,
      ),
    )
    .digest("hex");
  return { ...member(info), digest, assets: assets(messages) };
}

export function createOpenCodeTransfer(requester: OpenCodeRequester): RuntimeSessionTransferPort {
  const { client } = requester;
  const read = async (ref: NativeRef) =>
    requester.verifySession(await client.session.get({ sessionID: ref.externalSessionId }), ref);
  const checkGoal = async (sessionID: string, directory: string) => {
    const goal = await readOpenCodeGoal(client, sessionID, directory);
    if (goal?.status === "paused")
      throw new Error(
        `OpenCode cannot move the paused goal of ${sessionID}. Finish or clear the goal before moving.`,
      );
  };
  const capture = async (ref: NativeRef) => {
    const sessionID = ref.externalSessionId;
    await checkGoal(sessionID, ref.workingDirectory);
    const data = await client.experimental.session.export({ sessionID, sanitize: false });
    requester.verifySession(data.info, ref);
    if (
      data.info.revert ||
      !isDeepStrictEqual(data.messages, await readMessages(client, sessionID))
    )
      throw new Error(
        `OpenCode did not export the complete history of ${sessionID}. Finish pending work or undo the revert and retry.`,
      );
    return data;
  };
  return {
    sessionDirectory: (ref) =>
      requester.request(ref, "check the transfer destination", async () => {
        try {
          const info = await client.session.get({ sessionID: ref.externalSessionId });
          return info.location.directory;
        } catch (error) {
          if (isSessionNotFoundError(error) && error.sessionID === ref.externalSessionId)
            return null;
          throw error;
        }
      }),
    tree: (root) =>
      requester.request(root, "inspect the session family", async () => {
        const pending = [await read(root)];
        const seen = new Set<string>();
        for (const parent of pending) {
          if (seen.has(parent.id)) throw new Error("OpenCode repeated a session in the family.");
          seen.add(parent.id);
          await checkGoal(parent.id, parent.location.directory);
          for (const archived of [false, true]) {
            let cursor: string | undefined;
            const visited = new Set<string>();
            do {
              const page = await client.session.list({
                parentID: parent.id,
                archived,
                limit: 100,
                ...(cursor ? { cursor } : { order: "asc" }),
              });
              for (const child of page.data) {
                if (child.parentID !== parent.id)
                  throw new Error(`Unexpected parent of ${child.id}.`);
                pending.push(
                  requester.verifySession(child, { ...root, externalSessionId: child.id }),
                );
              }
              cursor = page.cursor.next ?? undefined;
              if (cursor && visited.has(cursor))
                throw new Error("OpenCode repeated a child cursor.");
              if (cursor) visited.add(cursor);
            } while (cursor);
          }
        }
        return pending.map(member);
      }),
    exportSession: (source) =>
      requester.request(source, "export the session", async () => {
        const data = await capture(source);
        return {
          content: describe(data),
          bytes: (async function* () {
            yield Buffer.from(JSON.stringify(data));
          })(),
        };
      }),
    importSession: (target, bytes, replacement) =>
      requester.request(target, "import the session", async () => {
        const chunks: Uint8Array[] = [];
        for await (const chunk of bytes) chunks.push(chunk);
        const data = z
          .custom<SessionTransferData>(
            (value) =>
              z
                .object({
                  info: z.object({ id: z.literal(target.externalSessionId) }),
                  messages: z.array(z.object({ id: z.string() })),
                })
                .safeParse(value).success,
          )
          .parse(JSON.parse(Buffer.concat(chunks).toString()));
        if (replacement)
          data.info.model = {
            id: replacement.modelId,
            providerID: replacement.providerId,
            variant: replacement.variant ?? "default",
          };
        const imported = await client.experimental.session.import({
          ...data,
          location: { directory: target.workingDirectory },
        });
        requester.verifySession(imported, target);
        const current = await capture(target);
        const content = describe(current);
        if (
          content.digest !== describe(data).digest ||
          !isDeepStrictEqual(current.info.model, data.info.model)
        )
          throw new Error(
            `The imported history or model of ${target.externalSessionId} changed. Check the target runtime.`,
          );
        return content;
      }),
    removeSession: (ref) =>
      requester.request(ref, "remove the transferred session", async () => {
        await read(ref);
        await client.session.remove({ sessionID: ref.externalSessionId });
      }),
  };
}
