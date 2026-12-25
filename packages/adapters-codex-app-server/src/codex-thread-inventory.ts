import { AgentRuntimeQueryError } from "@openducktor/core";
import type {
  CodexAppServerThreadItem,
  CodexAppServerThreadListParams,
  CodexAppServerTurn,
} from "@openducktor/contracts";
import {
  type CodexThreadInventory,
  type CodexThreadSnapshot,
  type CodexThreadStatusSnapshot,
  codexLoadedThreadIds,
  codexThreadList,
} from "./codex-app-server-threads";
import type {
  CodexAppServerAdapterOptions,
  CodexAppServerClient,
  CodexThreadHistoryReadResponse,
} from "./types";

type CodexThreadReadOptions = {
  expectedThreadCwd?: string | undefined;
};

/** How many turns one step of an item search asks at the same time. */
const ITEM_SEARCH_CONCURRENCY = 16;

type PendingInventoryRead = {
  mode: "read" | "refresh";
  promise: Promise<CodexThreadInventory>;
};

type PendingDirectoryInventoryRead = {
  runtimeId: string;
  promise: Promise<CodexThreadInventory>;
};

export class CodexThreadInventoryReader {
  private readonly inventoryByRuntimeId = new Map<string, CodexThreadInventory>();
  private readonly pendingInventoryByRuntimeId = new Map<string, PendingInventoryRead>();
  private readonly pendingDirectoryInventory = new Map<string, PendingDirectoryInventoryRead>();
  private readonly statusOverridesByRuntimeId = new Map<
    string,
    Map<string, CodexThreadStatusSnapshot>
  >();

  constructor(
    private readonly directoriesMatch: CodexAppServerAdapterOptions["directoriesMatch"],
  ) {}

  clearInventory(runtimeId: string): void {
    this.inventoryByRuntimeId.delete(runtimeId);
    this.pendingInventoryByRuntimeId.delete(runtimeId);
    for (const [readKey, pending] of this.pendingDirectoryInventory) {
      if (pending.runtimeId === runtimeId) {
        this.pendingDirectoryInventory.delete(readKey);
      }
    }
  }

  disposeRuntime(runtimeId: string): void {
    this.clearInventory(runtimeId);
    this.statusOverridesByRuntimeId.delete(runtimeId);
  }

  async read(client: CodexAppServerClient, runtimeId: string): Promise<CodexThreadInventory> {
    const existing = this.inventoryByRuntimeId.get(runtimeId);
    if (existing) {
      return this.withStatusOverrides(runtimeId, existing);
    }
    const pending = this.pendingInventoryByRuntimeId.get(runtimeId);
    if (pending) {
      return pending.promise;
    }
    return this.startInventoryRead(client, runtimeId, "read");
  }

  async refresh(client: CodexAppServerClient, runtimeId: string): Promise<CodexThreadInventory> {
    this.inventoryByRuntimeId.delete(runtimeId);
    const pending = this.pendingInventoryByRuntimeId.get(runtimeId);
    if (pending?.mode === "refresh") {
      return pending.promise;
    }
    return this.startInventoryRead(client, runtimeId, "refresh");
  }

  async readForDirectories(
    client: CodexAppServerClient,
    runtimeId: string,
    directories: readonly string[],
  ): Promise<CodexThreadInventory> {
    const readKey = JSON.stringify([runtimeId, ...directories]);
    const pending = this.pendingDirectoryInventory.get(readKey);
    if (pending) {
      return pending.promise;
    }
    const inventoryRead: PendingDirectoryInventoryRead = {
      runtimeId,
      promise: this.fetch(client, runtimeId, directories)
        .then((inventory) => this.withStatusOverrides(runtimeId, inventory))
        .finally(() => {
          if (this.pendingDirectoryInventory.get(readKey) === inventoryRead) {
            this.pendingDirectoryInventory.delete(readKey);
          }
        }),
    };
    this.pendingDirectoryInventory.set(readKey, inventoryRead);
    return inventoryRead.promise;
  }

  updateThreadStatus(runtimeId: string, threadId: string, status: CodexThreadStatusSnapshot): void {
    const statusOverrides =
      this.statusOverridesByRuntimeId.get(runtimeId) ??
      new Map<string, CodexThreadStatusSnapshot>();
    statusOverrides.set(threadId, status);
    this.statusOverridesByRuntimeId.set(runtimeId, statusOverrides);
  }

  clearThreadStatus(runtimeId: string, threadId: string): void {
    const statusOverrides = this.statusOverridesByRuntimeId.get(runtimeId);
    if (!statusOverrides) {
      return;
    }
    statusOverrides.delete(threadId);
    if (statusOverrides.size === 0) {
      this.statusOverridesByRuntimeId.delete(runtimeId);
    }
  }

  async readThreadHistory(
    client: CodexAppServerClient,
    input: {
      externalSessionId: string;
      workingDirectory: string;
    },
  ): Promise<CodexThreadHistoryReadResponse> {
    return this.readThreadWithTurns(client, input.externalSessionId, {
      expectedThreadCwd: input.workingDirectory,
    });
  }

  async readThreadWithTurns(
    client: CodexAppServerClient,
    threadId: string,
    options: CodexThreadReadOptions = {},
  ): Promise<CodexThreadHistoryReadResponse> {
    const response = await this.readThread(client, threadId, options);
    const pagedTurns = await this.fetchThreadTurns(client, threadId, "full");
    return { ...response, thread: { ...response.thread, turns: pagedTurns } };
  }

  /**
   * Finds one item without the other items of the thread. Codex has no lookup of an item without its
   * turn, and turns can repeat an item ID, because a model provider chooses the tool call IDs. So this
   * asks each turn, oldest first, and gives each turn that has the item, with only this item.
   * Returns null for a legacy thread, from which Codex cannot read single items.
   */
  async readThreadItem(
    client: CodexAppServerClient,
    input: {
      externalSessionId: string;
      workingDirectory: string;
    },
    itemId: string,
    readRunningItems: (turnId: string) => CodexAppServerThreadItem[],
  ): Promise<AsyncIterable<CodexThreadHistoryReadResponse> | null> {
    const response = await this.readThread(client, input.externalSessionId, {
      expectedThreadCwd: input.workingDirectory,
    });
    if (response.thread.historyMode !== "paginated") return null;
    return this.searchThreadItem(client, response, itemId, readRunningItems);
  }

  private async *searchThreadItem(
    client: CodexAppServerClient,
    { thread }: CodexThreadHistoryReadResponse,
    itemId: string,
    readRunningItems: (turnId: string) => CodexAppServerThreadItem[],
  ): AsyncGenerator<CodexThreadHistoryReadResponse> {
    for await (const turns of this.turnPages(client, thread.id, "notLoaded")) {
      // Codex can omit an unfinished item. Read the running items before Codex answers for their
      // turn, so an item that ends in between is still in one of the two.
      const newest = turns.at(-1);
      const running =
        newest?.status === "inProgress"
          ? readRunningItems(newest.id).find((item) => item.id === itemId)
          : undefined;
      for (let start = 0; start < turns.length; start += ITEM_SEARCH_CONCURRENCY) {
        const found = await Promise.all(
          turns.slice(start, start + ITEM_SEARCH_CONCURRENCY).map(async (turn) => {
            const { data } = await client.threadItemsRead({
              threadId: thread.id,
              turnId: turn.id,
              itemIds: [itemId],
            });
            const items = data.map(({ item }) => item);
            if (items.length === 0 && turn === newest && running) items.push(running);
            return { ...turn, items };
          }),
        );
        for (const turn of found) {
          if (turn.items.length > 0) yield { thread: { ...thread, turns: [turn] } };
        }
      }
    }
  }

  private async readThread(
    client: CodexAppServerClient,
    threadId: string,
    { expectedThreadCwd }: CodexThreadReadOptions,
  ): Promise<CodexThreadHistoryReadResponse> {
    const response = await client.threadRead({ threadId, includeTurns: false });
    if (
      expectedThreadCwd !== undefined &&
      (response.thread.id !== threadId ||
        !(await this.directoriesMatch(response.thread.cwd, expectedThreadCwd)))
    ) {
      throw new AgentRuntimeQueryError(
        "scope_mismatch",
        "The native session does not match the selected session and working directory. Select the matching session.",
      );
    }
    return response;
  }

  async readThreadTurnIds(client: CodexAppServerClient, threadId: string): Promise<Set<string>> {
    const turnIds = new Set<string>();
    for (const turn of await this.fetchThreadTurns(client, threadId, "summary")) {
      const turnId = turn.id;
      if (!turnId) {
        throw new Error(`Codex thread '${threadId}' returned a summary turn without an id.`);
      }
      turnIds.add(turnId);
    }
    return turnIds;
  }

  private startInventoryRead(
    client: CodexAppServerClient,
    runtimeId: string,
    mode: PendingInventoryRead["mode"],
  ): Promise<CodexThreadInventory> {
    const nextPending: PendingInventoryRead = {
      mode,
      promise: this.fetch(client, runtimeId).then(
        (inventory) => {
          if (this.pendingInventoryByRuntimeId.get(runtimeId) === nextPending) {
            this.inventoryByRuntimeId.set(runtimeId, inventory);
            this.pendingInventoryByRuntimeId.delete(runtimeId);
          }
          return this.withStatusOverrides(runtimeId, inventory);
        },
        (error) => {
          if (this.pendingInventoryByRuntimeId.get(runtimeId) === nextPending) {
            this.pendingInventoryByRuntimeId.delete(runtimeId);
          }
          throw error;
        },
      ),
    };
    this.pendingInventoryByRuntimeId.set(runtimeId, nextPending);
    return nextPending.promise;
  }

  private withStatusOverrides(
    runtimeId: string,
    inventory: CodexThreadInventory,
  ): CodexThreadInventory {
    const statusOverrides = this.statusOverridesByRuntimeId.get(runtimeId);
    if (!statusOverrides || statusOverrides.size === 0) {
      return inventory;
    }
    let projected: CodexThreadInventory | null = null;
    for (const [threadId, status] of statusOverrides) {
      const thread = inventory.threadsById.get(threadId);
      if (!thread) {
        continue;
      }
      if (!projected) {
        projected = {
          runtimeId: inventory.runtimeId,
          loadedIds: new Set(inventory.loadedIds),
          threadsById: new Map(inventory.threadsById),
        };
      }
      projected.loadedIds.add(threadId);
      projected.threadsById.set(threadId, { ...thread, status });
    }
    return projected ?? inventory;
  }

  private async fetch(
    client: CodexAppServerClient,
    runtimeId: string,
    directories?: readonly string[],
  ): Promise<CodexThreadInventory> {
    const [loadedIds, threads] = await Promise.all([
      this.fetchLoadedThreadIds(client),
      this.fetchThreads(client, directories),
    ]);
    return {
      runtimeId,
      loadedIds,
      threadsById: new Map(threads.map((thread) => [thread.id, thread])),
    };
  }

  private async fetchLoadedThreadIds(client: CodexAppServerClient): Promise<Set<string>> {
    const loadedIds = new Set<string>();
    let cursor: string | null = null;
    const seenCursors = new Set<string>();
    do {
      if (cursor) {
        seenCursors.add(cursor);
      }
      const response = await client.threadLoadedList({ cursor, limit: 100 });
      const pageIds = codexLoadedThreadIds(response);
      for (const threadId of pageIds) {
        loadedIds.add(threadId);
      }
      cursor = response.nextCursor;
      if (cursor && seenCursors.has(cursor)) {
        throw new Error("Codex thread/loaded/list returned a repeated pagination cursor.");
      }
    } while (cursor);
    return loadedIds;
  }

  private async fetchThreads(
    client: CodexAppServerClient,
    directories?: readonly string[],
  ): Promise<CodexThreadSnapshot[]> {
    const threads: CodexThreadSnapshot[] = [];
    let cursor: string | null = null;
    const seenCursors = new Set<string>();
    do {
      if (cursor) {
        seenCursors.add(cursor);
      }
      const threadListInput: CodexAppServerThreadListParams = {
        cursor,
        limit: 100,
        sourceKinds: ["cli", "vscode", "exec", "appServer", "subAgent", "unknown"],
      };
      if (directories) {
        threadListInput.useStateDbOnly = true;
        if (directories.length > 0) {
          threadListInput.cwd = [...directories];
        }
      }
      const response = await client.threadList(threadListInput);
      threads.push(...codexThreadList(response));
      cursor = response.nextCursor;
      if (cursor && seenCursors.has(cursor)) {
        throw new Error("Codex thread/list returned a repeated pagination cursor.");
      }
    } while (cursor);
    return threads;
  }

  private async fetchThreadTurns(
    client: CodexAppServerClient,
    threadId: string,
    itemsView: "full" | "summary",
  ): Promise<CodexAppServerTurn[]> {
    const turns: CodexAppServerTurn[] = [];
    for await (const page of this.turnPages(client, threadId, itemsView)) turns.push(...page);
    return turns;
  }

  private async *turnPages(
    client: CodexAppServerClient,
    threadId: string,
    itemsView: "full" | "summary" | "notLoaded",
  ): AsyncGenerator<CodexAppServerTurn[]> {
    let cursor: string | null = null;
    const seenCursors = new Set<string>();
    do {
      if (cursor) {
        seenCursors.add(cursor);
      }
      const response = await client.threadTurnsList({
        threadId,
        cursor,
        limit: 100,
        sortDirection: "asc",
        itemsView,
      });
      yield response.data;
      cursor = response.nextCursor;
      if (cursor && seenCursors.has(cursor)) {
        throw new Error("Codex thread/turns/list returned a repeated pagination cursor.");
      }
    } while (cursor);
  }
}
