import { AgentRuntimeQueryError } from "@openducktor/core";
import type { CodexAppServerThreadListParams, CodexAppServerTurn } from "@openducktor/contracts";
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
  /** Reads only the turn of this item, with only this item. A legacy thread reads all turns. */
  itemId?: string | undefined;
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
    itemId?: string,
  ): Promise<CodexThreadHistoryReadResponse> {
    return this.readThreadWithTurns(client, input.externalSessionId, {
      expectedThreadCwd: input.workingDirectory,
      itemId,
    });
  }

  async readThreadWithTurns(
    client: CodexAppServerClient,
    threadId: string,
    options: CodexThreadReadOptions = {},
  ): Promise<CodexThreadHistoryReadResponse> {
    const response = await client.threadRead({ threadId, includeTurns: false });
    const { expectedThreadCwd, itemId } = options;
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
    // Codex reads single items only from paginated threads.
    const pagedTurns =
      itemId !== undefined && response.thread.historyMode === "paginated"
        ? await this.fetchItemTurn(client, threadId, itemId)
        : await this.fetchThreadTurns(client, threadId, "full");
    return { ...response, thread: { ...response.thread, turns: pagedTurns } };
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

  /**
   * Codex has no lookup of an item without its turn, so this asks each turn for the item, newest
   * first. Without a match it returns the newest turn without items, because Codex can omit an
   * unfinished item of that turn.
   */
  private async fetchItemTurn(
    client: CodexAppServerClient,
    threadId: string,
    itemId: string,
  ): Promise<CodexAppServerTurn[]> {
    let newest: CodexAppServerTurn | undefined;
    for await (const turns of this.turnPages(client, threadId, "desc", "notLoaded")) {
      newest ??= turns[0];
      for (let start = 0; start < turns.length; start += ITEM_SEARCH_CONCURRENCY) {
        const found = await Promise.all(
          turns.slice(start, start + ITEM_SEARCH_CONCURRENCY).map(async (turn) => {
            const { data } = await client.threadItemsRead({
              threadId,
              turnId: turn.id,
              itemIds: [itemId],
            });
            return { ...turn, items: data.map(({ item }) => item) };
          }),
        );
        const match = found.find((turn) => turn.items.length > 0);
        if (match) return [match];
      }
    }
    return newest ? [{ ...newest, items: [] }] : [];
  }

  private async fetchThreadTurns(
    client: CodexAppServerClient,
    threadId: string,
    itemsView: "full" | "summary",
  ): Promise<CodexAppServerTurn[]> {
    const turns: CodexAppServerTurn[] = [];
    for await (const page of this.turnPages(client, threadId, "asc", itemsView)) {
      turns.push(...page);
    }
    return turns;
  }

  private async *turnPages(
    client: CodexAppServerClient,
    threadId: string,
    sortDirection: "asc" | "desc",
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
        sortDirection,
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
