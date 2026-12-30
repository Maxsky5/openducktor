import { test, expect } from "bun:test";
import { prepareFixture } from "./opencode-v2-live.test-support";
import { ref, session, response, cursorPage } from "./opencode-v2.test-support";

test("moves a complete native session to a different directory and changes only its current model", async () => {
  const target = { ...ref, workingDirectory: "/other" };
  const model = { providerId: "provider", modelId: "new", variant: "high" };
  let info = session();
  const previewId = crypto.randomUUID();
  const screenshot = "2026-12-29T21-16-08.110Z-000000013-" + crypto.randomUUID() + ".png";
  const messages = [
    {
      type: "user",
      id: "msg_original",
      model: info.model,
      content: [{ type: "text", text: "original" }],
    },
    {
      type: "assistant",
      id: "msg_tool",
      content: [
        {
          type: "tool",
          state: {
            status: "completed",
            content: [
              {
                type: "text",
                text: JSON.stringify({ htmlPreview: { previewId, title: "Review", byteSize: 28 } }),
              },
            ],
            metadata: {
              toolCalls: [
                { output: "Saved to file:///config/browser/screenshots/repo/" + screenshot + "." },
              ],
            },
          },
        },
      ],
    },
  ];
  const fixture = prepareFixture(({ url, body }) => {
    if (url.pathname === "/api/rpc/opencode.goal/get") return Response.json({ output: null });
    if (url.pathname.endsWith("/export")) {
      expect(url.searchParams.get("sanitize")).toBe("false");
      return response({ info, messages });
    }
    if (url.pathname.endsWith("/message")) return cursorPage(messages);
    if (url.pathname.endsWith("/import")) {
      expect(body.location).toEqual({ directory: "/other" });
      expect(body.messages).toEqual(messages);
      expect(body.info).toMatchObject({
        model: { id: "new", providerID: "provider", variant: "high" },
      });
      info = session({
        location: { directory: "/other" },
        model: { id: "new", providerID: "provider", variant: "high" },
      });
      return response(info);
    }
    return undefined;
  });
  const runtime = await fixture.prepare();
  try {
    const { bytes, content } = await runtime.sessionTransfer.exportSession(ref);
    expect(content.assets).toEqual([
      { kind: "preview", id: previewId },
      { kind: "screenshot", id: screenshot },
    ]);
    const imported = await runtime.sessionTransfer.importSession(target, bytes, model);
    expect(imported).toMatchObject({
      digest: content.digest,
      model,
      workingDirectory: target.workingDirectory,
      externalSessionId: ref.externalSessionId,
    });
  } finally {
    await runtime.release();
  }
});

test("refuses an export that omits an unsettled message", async () => {
  const fixture = prepareFixture(({ url }) => {
    if (url.pathname === "/api/rpc/opencode.goal/get") return Response.json({ output: null });
    if (url.pathname.endsWith("/export")) return response({ info: session(), messages: [] });
    if (url.pathname.endsWith("/message")) return cursorPage([{ id: "msg_late" }]);
    return undefined;
  });
  const runtime = await fixture.prepare();
  try {
    await expect(runtime.sessionTransfer.exportSession(ref)).rejects.toThrow("complete history");
  } finally {
    await runtime.release();
  }
});

test("refuses a paused OpenCode goal even if the native conversation is idle", async () => {
  const fixture = prepareFixture(({ url }) => {
    if (url.pathname === "/api/rpc/opencode.goal/get")
      return Response.json({ output: { objective: "Finish the audit", status: "paused" } });
    return undefined;
  });
  const runtime = await fixture.prepare();
  try {
    await expect(runtime.sessionTransfer.exportSession(ref)).rejects.toThrow(
      "Finish or clear the goal",
    );
  } finally {
    await runtime.release();
  }
});
