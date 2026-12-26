import { afterAll, describe, expect, test } from "bun:test";
import type { BrowserTabOwner, WorkspaceSession } from "@openducktor/contracts";
import { Effect } from "effect";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { BrowserServiceError } from "../browser/browser-service-error";
import {
  makePty,
  makeService,
  removeFakeShell,
  workspaceSessionRecord,
  workspaceTerminalDependencies,
} from "../terminals/test-support/terminal-service-harness";
import { createWorkspaceSessionDraftRelease } from "./workspace-session-draft-release";

afterAll(removeFakeShell);

const draft = { workspaceId: "workspace-1", sessionId: "draft-1" };

const setup = async ({ hasChildProcesses = true } = {}) => {
  const records = new Map<string, WorkspaceSession>();
  const dependencies = workspaceTerminalDependencies(records);
  const pty = makePty(true, hasChildProcesses);
  const { service: terminals } = await makeService(
    pty,
    undefined,
    undefined,
    undefined,
    dependencies,
  );
  const closedOwners: BrowserTabOwner[] = [];
  const browserTabs: Parameters<typeof createWorkspaceSessionDraftRelease>[0]["browserTabs"] = {
    closeOwnerTabs: (owner) => Effect.sync(() => closedOwners.push(owner) > 0),
  };
  const release = createWorkspaceSessionDraftRelease({
    store: dependencies.store,
    terminals,
    browserTabs,
  });
  const openTerminal = () =>
    Effect.runPromise(
      terminals.create({
        runnerId: TEST_RUNNER_ID,
        workingDir: "/repo",
        context: { kind: "workspace_session", ...draft },
        draft: true,
      }),
    );
  const listTerminals = async () =>
    (await Effect.runPromise(terminals.list({ kind: "all" }))).terminals;
  return {
    records,
    pty,
    terminals,
    browserTabs,
    closedOwners,
    release,
    openTerminal,
    listTerminals,
  };
};

describe("workspace session draft release", () => {
  test("stops the terminals and closes the web pages of the draft", async () => {
    const h = await setup();
    await h.openTerminal();

    expect(await Effect.runPromise(h.release(draft))).toBe(true);

    expect(await h.listTerminals()).toEqual([]);
    expect(h.closedOwners).toEqual([{ kind: "workspace_session", ...draft }]);
  });

  test("finds a command that no shell integration reports", async () => {
    const h = await setup();
    const { ref } = await h.openTerminal();
    expect(await Effect.runPromise(h.terminals.listBusyInWorkspaceSession(draft))).toEqual([
      ref.terminalId,
    ]);
    const other = { ...draft, sessionId: "draft-2" };
    expect(await Effect.runPromise(h.terminals.listBusyInWorkspaceSession(other))).toEqual([]);
  });

  test("finds a command of the shell itself, which has no child process", async () => {
    const h = await setup({ hasChildProcesses: false });
    const { ref } = await h.openTerminal();
    const busy = () => Effect.runPromise(h.terminals.listBusyInWorkspaceSession(draft));
    const nonce = h.pty.launches[0]?.commandNonce;
    const report = async (sequence: string) => {
      h.pty.emit(new TextEncoder().encode(sequence));
      await Bun.sleep(5);
    };
    expect(await busy()).toEqual([]);
    await report(`\u001b]633;E;read -r answer;${nonce}\u0007\u001b]633;C\u0007`);
    expect(await busy()).toEqual([ref.terminalId]);
    await report(`\u001b]633;D;0;${nonce}\u0007`);
    expect(await busy()).toEqual([]);
  });

  test("succeeds for a draft without tools", async () => {
    const h = await setup();
    await Effect.runPromise(h.release(draft));
    expect(await h.listTerminals()).toEqual([]);
  });

  test("keeps the tools of a draft that started its session", async () => {
    const h = await setup();
    await h.openTerminal();
    h.records.set(
      draft.sessionId,
      workspaceSessionRecord(draft.sessionId, {
        kind: "local_repo_root",
        workingDirectory: "/repo",
      }),
    );

    expect(await Effect.runPromise(h.release(draft))).toBe(false);
    expect(await h.listTerminals()).toHaveLength(1);
    expect(h.closedOwners).toEqual([]);
  });

  test("reports a terminal or a page that cannot close, and a retry ends the rest", async () => {
    const h = await setup();
    await h.openTerminal();
    h.pty.failNextTerminate();
    expect(await Effect.runPromise(Effect.flip(h.release(draft)))).toMatchObject({
      _tag: "TerminalServiceError",
    });
    expect(h.closedOwners).toEqual([]);

    const closeOwnerTabs = h.browserTabs.closeOwnerTabs;
    const pageFailure = new BrowserServiceError({
      code: "browser_engine_error",
      operation: "browser.tab.close",
      message: "The browser could not close the tab.",
    });
    h.browserTabs.closeOwnerTabs = () => Effect.fail(pageFailure);
    expect(await Effect.runPromise(Effect.flip(h.release(draft)))).toBe(pageFailure);

    h.browserTabs.closeOwnerTabs = closeOwnerTabs;
    await Effect.runPromise(h.release(draft));
    expect(await h.listTerminals()).toEqual([]);
    expect(h.closedOwners).toHaveLength(1);
  });
});
