import type { Effect } from "effect";
import type {
  CodexAppServerThreadTurnsListParams,
  CodexAppServerThreadTurnsListResponse,
} from "@openducktor/contracts";
import type { CodexSessionHistoryError } from "./codex-session-history-error";

type CodexSessionHistoryPageInput = {
  runtimeId: string;
} & CodexAppServerThreadTurnsListParams;

export type CodexSessionHistoryPort = {
  listThreadTurns(
    input: CodexSessionHistoryPageInput,
  ): Effect.Effect<CodexAppServerThreadTurnsListResponse, CodexSessionHistoryError>;
};
