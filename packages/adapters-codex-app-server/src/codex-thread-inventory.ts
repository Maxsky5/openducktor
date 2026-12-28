import { AgentRuntimeQueryError } from "@openducktor/core";
import type { CodexAppServerThreadItem, CodexAppServerTurn } from "@openducktor/contracts";
import type {
  CodexAppServerAdapterOptions,
  CodexAppServerClient,
  CodexThreadHistoryReadResponse,
} from "./types";

type CodexThreadReadOptions = {
  expectedThreadCwd?: string | undefined;
  /** The `thread/read` response of this read, when the caller already has it. */
  thread?: CodexThreadHistoryReadResponse | undefined;
};

/** How many turns one step of an item search asks at the same time. */
const ITEM_SEARCH_CONCURRENCY = 16;

export class CodexThreadInventoryReader {
  constructor(
    private readonly directoriesMatch: CodexAppServerAdapterOptions["directoriesMatch"],
  ) {}

  async readThreadHistory(
    client: CodexAppServerClient,
    input: {
      externalSessionId: string;
      workingDirectory: string;
    },
    thread?: CodexThreadHistoryReadResponse,
  ): Promise<CodexThreadHistoryReadResponse> {
    return this.readThreadWithTurns(client, input.externalSessionId, {
      expectedThreadCwd: input.workingDirectory,
      thread,
    });
  }

  async readThreadWithTurns(
    client: CodexAppServerClient,
    threadId: string,
    options: CodexThreadReadOptions = {},
  ): Promise<CodexThreadHistoryReadResponse> {
    const response = options.thread ?? (await this.readThread(client, threadId, options));
    const pagedTurns = await this.fetchThreadTurns(client, threadId, "full");
    return { ...response, thread: { ...response.thread, turns: pagedTurns } };
  }

  /**
   * Finds one item of a paginated thread without its other items. Codex has no lookup of an item
   * without its turn, and turns can repeat an item ID, because a model provider chooses the tool call
   * IDs. So this asks each turn, oldest first, and gives each turn that has the item, with only this
   * item.
   */
  async *searchThreadItem(
    client: CodexAppServerClient,
    { thread }: CodexThreadHistoryReadResponse,
    itemId: string,
    readRunningItems: (turnId: string) => CodexAppServerThreadItem[],
  ): AsyncGenerator<CodexThreadHistoryReadResponse> {
    for await (const turns of this.turnPages(client, thread.id, "notLoaded")) {
      const newest = turns.at(-1);
      for (let start = 0; start < turns.length; start += ITEM_SEARCH_CONCURRENCY) {
        const found = await Promise.all(
          turns.slice(start, start + ITEM_SEARCH_CONCURRENCY).map(async (turn) => {
            // Codex can omit an unfinished item. Read the running items just before Codex answers
            // for their turn, so an item that ends in between is still in one of the two.
            const running =
              turn === newest && turn.status === "inProgress"
                ? readRunningItems(turn.id).find((item) => item.id === itemId)
                : undefined;
            const { data } = await client.threadItemsRead({
              threadId: thread.id,
              turnId: turn.id,
              itemIds: [itemId],
            });
            const items = data.map(({ item }) => item);
            if (items.length === 0 && running) items.push(running);
            return { ...turn, items };
          }),
        );
        for (const turn of found) {
          if (turn.items.length > 0) yield { thread: { ...thread, turns: [turn] } };
        }
      }
    }
  }

  async readThread(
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
