import { browserKeyEvent } from "../../../application/browser/browser-view-key";
import { readImageDimensions } from "../../../application/attachments/image-dimensions";
import {
  createBrowserViewReader,
  encodeBrowserViewFrame,
  browserViewServerSchema,
} from "@openducktor/contracts";
import {
  createBrowserServiceHarness,
  tabId,
  taskOwner,
  waitUntil,
} from "../../../application/browser/test-support/browser-service-harness";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { BrowserEngineState } from "@openducktor/contracts";
import { Effect } from "effect";
import type { BrowserEnginePort } from "../../../ports/browser-engine-port";
import { BROWSER_ENGINE_CONFORMANCE_CHECKS } from "../../../testing/browser-engine-conformance";
import {
  type BrowserConformanceInput,
  type BrowserConformancePages,
  startBrowserConformancePages,
  evaluateValue,
  withTab,
  withSession,
  waitForPage,
  recordEngineEvents,
  nextSessionEvent,
} from "../../../testing/browser-engine-conformance-support";
import { createChromeForTestingBrowserEngine } from "./chrome-for-testing-engine";

/**
 * Runs only when `ODT_CHROME_FOR_TESTING_CONFIG_ROOT` names a config root. `bun run
 * test:browser-conformance` in `packages/host` sets it to a cache folder. When the folder has no
 * pinned Chrome for Testing, the run installs it with the real installer.
 */
const configRoot = process.env.ODT_CHROME_FOR_TESTING_CONFIG_ROOT;

// The first run downloads about 200 MB.
const INSTALL_TIMEOUT_MS = 10 * 60_000;

/** Installs the pinned Chrome for Testing when the engine is not ready. */
const installChromeForTesting = async (engine: BrowserEnginePort): Promise<void> => {
  if (engine.state().kind === "ready") return;
  console.log(`Installing Chrome for Testing into ${configRoot}.`);
  let unsubscribe = () => {};
  const settled = new Promise<BrowserEngineState>((resolve) => {
    unsubscribe = engine.subscribe((event) => {
      if (event.type !== "state_changed") return;
      if (event.state.kind !== "downloading" && event.state.kind !== "verifying") {
        resolve(event.state);
      }
    });
  });
  try {
    await Effect.runPromise(engine.installer?.start() ?? Effect.void);
    const final = await settled;
    if (final.kind !== "ready") {
      throw new Error(`Chrome for Testing did not install: ${JSON.stringify(final)}`);
    }
  } finally {
    unsubscribe();
  }
};

describe.skipIf(configRoot === undefined)("Chrome for Testing engine conformance", () => {
  let engine: BrowserEnginePort;
  let pages: BrowserConformancePages;
  let input: BrowserConformanceInput;
  const workspaceId = `conformance-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    engine = await Effect.runPromise(
      createChromeForTestingBrowserEngine({
        configRoot: path.resolve(configRoot ?? ""),
        platform: process.platform,
        arch: process.arch,
      }),
    );
    await installChromeForTesting(engine);
    pages = await startBrowserConformancePages();
    input = { engine, pages, workspaceId };
  }, INSTALL_TIMEOUT_MS);

  afterAll(async () => {
    await Effect.runPromise(Effect.ignore(engine.deleteWorkspaceProfile(workspaceId)));
    await Effect.runPromise(engine.dispose());
    await pages.close();
  });

  const evaluateInTab = (id: string, expression: string) =>
    Effect.runPromise(
      Effect.scoped(
        engine
          .openSession(id)
          .pipe(
            Effect.flatMap((session) =>
              session.send("Runtime.evaluate", { expression, returnByValue: true }),
            ),
          ),
      ),
    );

  test("the opener keeps its capture size after a popup closes", async () => {
    await withTab(input, "/page", async (id) => {
      const events = recordEngineEvents(engine);
      const size = { width: 390, height: 844 };
      try {
        await Effect.runPromise(engine.setViewport(id, size));
        await withSession(input, id, async (session) => {
          await waitForPage(session, "Conformance page");
          await session.request("Runtime.evaluate", {
            expression: 'window.open("/second", "_blank"); true',
            userGesture: true,
          });
        });
        const popup = await events.next("popup", (event) => event.type === "popup_opened");
        try {
          await withSession(input, popup.tabId, (session) => waitForPage(session, "Second page"));
        } finally {
          await Effect.runPromise(engine.closeTab(popup.tabId));
        }
      } finally {
        events.stop();
      }
      await Effect.runPromise(Effect.scoped(engine.holdWake(id)));
      await withSession(input, id, async (session) => {
        const first = nextSessionEvent(session, "Page.screencastFrame");
        await session.request("Page.startScreencast", { format: "jpeg" });
        expect((await first).params.metadata).toMatchObject({
          deviceWidth: size.width,
          deviceHeight: size.height,
        });
      });
    });
  });

  test("a live view updates a still page on resize and reports the focus of each tap", async () => {
    const { service, events } = createBrowserServiceHarness({
      engine: { ...engine, dispose: () => Effect.void },
    });
    const run = Effect.runPromise;
    const id = tabId(1);
    const titled = (title: string) =>
      events.some(
        (event) => event.type === "tab_upserted" && event.tab.title === title && event.tab.live,
      );
    try {
      await run(
        service.openTab({
          runnerId: TEST_RUNNER_ID,
          tabId: id,
          owner: taskOwner,
          address: pages.origin + "/agent",
          page: "host",
        }),
      );
      await waitUntil(() => titled("Agent page"), 10000);
      await evaluateInTab(
        id,
        `document.body.insertAdjacentHTML("beforeend",
        '<input style="position:absolute;left:8px;top:50px;height:24px">' +
        '<input style="position:absolute;left:8px;top:90px;height:24px">' +
        '<iframe style="position:absolute;left:0;top:126px;height:64px;border:0" srcdoc="<input><br><input readonly>"></iframe>')`,
      );
      const taps: Array<{ tapId: number; editable: boolean }> = [];
      const read = createBrowserViewReader(8 * 1024 * 1024);
      const pictures: { width: number; pictureId: number }[] = [];
      const pixels: number[] = [];
      const end = Promise.withResolvers<null>();
      const pointer = {
        type: "pointer",
        x: 20,
        y: 16,
        button: "left",
        clickCount: 1,
        modifiers: { alt: false, ctrl: false, shift: false, meta: false },
      } as const;
      async function* inputFrames() {
        let confirmed = 0;
        for (const width of [590, 390, 822]) {
          yield encodeBrowserViewFrame({ type: "page_area", width, height: 787, claim: true });
          let receivedWidth: number;
          do {
            await waitUntil(() => pictures.length > 0, 3000);
            const picture = pictures.shift();
            if (!picture) throw new Error("Missing browser picture.");
            receivedWidth = picture.width;
            confirmed = picture.pictureId;
            yield encodeBrowserViewFrame({ type: "picture_shown", pictureId: confirmed });
          } while (receivedWidth !== width);
        }
        // Fill the window for a 100 ms round trip. Confirm only the latest picture.
        // Animate part of the page across two capture renewals. The viewer must
        // still receive the final full-size picture and be able to interact.
        pixels.length = 0;
        await evaluateInTab(
          id,
          `{
          const bar = document.createElement("div");
          bar.style.cssText = "position:absolute;top:200px;width:200px;height:40px;background:red";
          document.body.append(bar);
          const start = performance.now();
          function animate(now) {
            bar.style.transform = "translateX(" + Math.sin(now / 145) * 50 + "px)";
            if (now - start < 2100) requestAnimationFrame(animate);
            else document.title = "Motion ended";
          }
          requestAnimationFrame(animate)
        }`,
        );
        await waitUntil(() => pictures.some((p) => p.pictureId >= confirmed + 6), 3000);
        const during = pictures.at(-1)!;
        pictures.length = 0;
        yield encodeBrowserViewFrame({ type: "picture_shown", pictureId: during.pictureId });
        while (!titled("Motion ended") || pixels.at(-1) !== 1644) {
          await waitUntil(() => pictures.length > 0, 3000);
          const next = pictures.pop()!;
          pictures.length = 0;
          yield encodeBrowserViewFrame({ type: "picture_shown", pictureId: next.pictureId });
        }
        expect(pixels.some((width) => width <= 822)).toBe(true);
        await evaluateInTab(
          id,
          `
          const component = document.body.appendChild(document.createElement("div"));
          component.style.cssText = "position:absolute;left:8px;top:260px";
          component.attachShadow({mode:"open"}).innerHTML = "<input>"`,
        );
        for (const [tapId, y] of [60, 100, 144, 164, 270, 16].entries()) {
          yield encodeBrowserViewFrame({ ...pointer, y, action: "down" });
          yield encodeBrowserViewFrame({ ...pointer, y, action: "up", tapId });
          await waitUntil(() => taps.length === tapId + 1);
        }
        await end.promise;
      }
      const frames = inputFrames();
      const session = run(
        service.view(id, "viewer", {
          read: async () => (await frames.next()).value ?? null,
          write: async (chunk) => {
            for (const { header, body } of read(chunk)) {
              const message = browserViewServerSchema.parse(JSON.parse(header));
              if (message.type === "picture") {
                expect(body?.[0]).toBe(255);
                pictures.push(message);
                if (body) pixels.push(readImageDimensions(body)?.width ?? 0);
              } else if (message.type === "tap_result")
                taps.push({ tapId: message.tapId, editable: message.editable });
            }
          },
          reset() {},
          end() {},
        }),
      );
      try {
        await Promise.race([
          session,
          waitUntil(() => titled("Pressed") && taps.length === 6, 10000),
        ]);
        expect(taps).toEqual([
          { tapId: 0, editable: true },
          { tapId: 1, editable: true },
          { tapId: 2, editable: true },
          { tapId: 3, editable: false },
          { tapId: 4, editable: true },
          { tapId: 5, editable: false },
        ]);
      } finally {
        end.resolve(null);
        await session;
      }
      expect((await run(service.listTabs()))[0]).toMatchObject({ title: "Pressed", live: true });
    } finally {
      await run(service.closeTab(id));
      await run(service.dispose());
      await run(engine.deleteWorkspaceProfile(taskOwner.workspaceId));
    }
  });
  test.skipIf(process.platform !== "darwin")(
    "a live view can select, replace and undo text with Command",
    async () => {
      await withTab(input, "/form", (id) =>
        withSession(input, id, async (session) => {
          await waitForPage(session, "Form page");
          await evaluateValue(
            session,
            'window.field = document.querySelector("input"); field.focus(); field.value = "original"',
          );
          const shortcut = async (code: string, key: string, shift = false) => {
            for (const action of ["down", "up"] as const) {
              await session.request(
                "Input.dispatchKeyEvent",
                browserKeyEvent({
                  type: "key",
                  action,
                  code,
                  key,
                  text: null,
                  repeat: false,
                  modifiers: { meta: true, ctrl: false, alt: false, shift },
                }),
              );
            }
          };
          await shortcut("ArrowLeft", "ArrowLeft");
          expect(await evaluateValue(session, "field.selectionEnd")).toBe(0);
          await shortcut("ArrowRight", "ArrowRight", true);
          expect(await evaluateValue(session, "field.selectionEnd - field.selectionStart")).toBe(8);
          await session.request("Input.insertText", { text: "new" });
          await shortcut("KeyZ", "z");
          expect(await evaluateValue(session, "field.value")).toBe("original");
          await shortcut("KeyZ", "Z", true);
          expect(await evaluateValue(session, "field.value")).toBe("new");
          await shortcut("KeyA", "a");
          expect(await evaluateValue(session, "field.selectionEnd - field.selectionStart")).toBe(3);
        }),
      );
    },
  );

  test("Cut requires a successful write and the same selection on a live page", async () => {
    const { service, events } = createBrowserServiceHarness({
      engine: { ...engine, dispose: () => Effect.void },
    });
    const run = Effect.runPromise;
    const id = tabId(2);
    try {
      await run(
        service.openTab({
          runnerId: TEST_RUNNER_ID,
          tabId: id,
          owner: taskOwner,
          address: pages.origin + "/agent",
          page: "host",
        }),
      );
      await waitUntil(
        () =>
          events.some(
            (event) =>
              event.type === "tab_upserted" && event.tab.title === "Agent page" && event.tab.live,
          ),
        10000,
      );
      const evaluate = (expression: string) => evaluateInTab(id, expression);
      await evaluate(`document.body.innerHTML='<textarea></textarea><textarea></textarea>';
        window.fields=document.querySelectorAll('textarea');
        fields[0].value="x".repeat(65537); fields[0].select()`);
      const lengths = () => evaluate("Array.from(fields,f=>f.value.length)");
      const read = createBrowserViewReader(8 * 1024 * 1024);
      const replies: unknown[] = [];
      const cut = (requestId: number) =>
        encodeBrowserViewFrame({ type: "copy", cut: true, requestId });
      const ack = (requestId: number, written: boolean) =>
        encodeBrowserViewFrame({ type: "cut_result", written, requestId });
      async function* inputFrames() {
        yield cut(1);
        await waitUntil(() => replies.length === 1);
        expect(replies[0]).toMatchObject({
          type: "protocol_error",
          failure: { code: "message_too_large" },
        });
        expect(await lengths()).toMatchObject({ result: { value: [65537, 0] } });
        await evaluate('fields[0].value=fields[1].value="a".repeat(65536); fields[0].select()');
        yield cut(2);
        await waitUntil(() => replies.length === 2);
        expect(replies[1]).toMatchObject({ type: "copied", text: "a".repeat(65536), cut: true });
        yield ack(2, false);
        yield cut(3);
        await waitUntil(() => replies.length === 3);
        await evaluate("fields[1].select()");
        yield ack(3, true);
        await waitUntil(() => replies.length === 4);
        expect(replies[3]).toMatchObject({
          type: "protocol_error",
          failure: { code: "browser_action_failed" },
        });
        expect(await lengths()).toMatchObject({ result: { value: [65536, 65536] } });
        yield cut(4);
        await waitUntil(() => replies.length === 5);
        yield ack(4, true);
        yield encodeBrowserViewFrame({ type: "copy", cut: false, requestId: 5 });
        await waitUntil(() => replies.length === 6);
        expect(replies[5]).toEqual({ type: "copied", requestId: 5, text: "" });
        await evaluate(`const frame = document.body.appendChild(document.createElement("iframe"));
          const root = frame.contentDocument.body.attachShadow({mode:"open"});
          root.innerHTML = "<textarea>inside</textarea>";
          window.innerField = root.querySelector("textarea");
          innerField.select()`);
        yield encodeBrowserViewFrame({ type: "copy", cut: false, requestId: 6 });
        await waitUntil(() => replies.length === 7);
        expect(replies[6]).toEqual({ type: "copied", requestId: 6, text: "inside" });
        yield cut(7);
        await waitUntil(() => replies.length === 8);
        await evaluate("fields[0].select()");
        yield ack(7, true);
        await waitUntil(() => replies.length === 9);
        expect(replies[8]).toMatchObject({ type: "protocol_error" });
        expect(await evaluate("innerField.value")).toMatchObject({ result: { value: "inside" } });
        await evaluate("innerField.select()");
        yield cut(8);
        await waitUntil(() => replies.length === 10);
        yield ack(8, true);
      }
      const frames = inputFrames();
      await run(
        service.view(id, "viewer", {
          read: async () => (await frames.next()).value ?? null,
          write: async (chunk) => {
            for (const { header } of read(chunk)) {
              const message = browserViewServerSchema.parse(JSON.parse(header));
              if (message.type === "copied" || message.type === "protocol_error")
                replies.push(message);
            }
          },
          reset() {},
          end() {},
        }),
      );
      expect(await lengths()).toMatchObject({ result: { value: [65536, 0] } });
      expect(await evaluate("innerField.value")).toMatchObject({ result: { value: "" } });
    } finally {
      await run(service.closeTab(id));
      await run(service.dispose());
      await run(engine.deleteWorkspaceProfile(taskOwner.workspaceId));
    }
  });
  for (const [name, verify] of BROWSER_ENGINE_CONFORMANCE_CHECKS) {
    test(name, () => verify(input));
  }
});
