import { parseCodexAppServerRequestResult, type CodexAppServerTurn } from "@openducktor/contracts";
import { Effect } from "effect";
import type { CodexAppServerError, CodexAppServerPort } from "../../ports/codex-app-server-port";

type CodexTurnReaderPort = Pick<CodexAppServerPort, "request">;

const isActiveCodexTurn = (turn: CodexAppServerTurn): boolean =>
  turn.id.length > 0 && turn.startedAt !== null && turn.completedAt === null;

export const findActiveCodexTurnId = (
  codexAppServer: CodexTurnReaderPort,
  runtimeId: string,
  threadId: string,
): Effect.Effect<string | null, CodexAppServerError> =>
  Effect.gen(function* () {
    const response = yield* codexAppServer.request({
      runtimeId,
      method: "thread/turns/list",
      params: {
        threadId,
        limit: 20,
        sortDirection: "desc",
        itemsView: "summary",
      },
    });
    // The transport already checked the result. This parse only narrows its type.
    const { data } = parseCodexAppServerRequestResult("thread/turns/list", response);
    return data.find(isActiveCodexTurn)?.id ?? null;
  });
