import type { CodexAppServerRequestId } from "@openducktor/contracts";
import type { AgentPendingApprovalRequest, AgentPendingQuestionRequest } from "@openducktor/core";
import { codexServerRequestKey } from "./codex-app-server-approvals";
import type { ActiveCodexTurn } from "./codex-app-server-shared";
import { codexServerRequestTurnId } from "./codex-app-server-requests";
import { type CodexSubagentRoute, sameCodexSubagentRoute } from "./codex-subagent-link-state";
import type { CodexServerRequestRecord } from "./types";

type CodexPendingQuestionInput = Pick<AgentPendingQuestionRequest, "questions">;

type PendingApprovalRequestProjection = Omit<
  AgentPendingApprovalRequest,
  "requestId" | "requestInstanceId"
>;

type PendingQuestionRequestProjection = Omit<
  AgentPendingQuestionRequest,
  "requestId" | "requestInstanceId"
>;

export type PendingApprovalEntry = {
  runtimeId: string;
  threadId: string;
  request: AgentPendingApprovalRequest;
  nativeRequest: CodexServerRequestRecord;
  route?: CodexSubagentRoute;
};

export type PendingQuestionEntry = {
  runtimeId: string;
  threadId: string;
  request: AgentPendingQuestionRequest;
  nativeRequest: CodexServerRequestRecord;
  questionIds: string[];
  input: CodexPendingQuestionInput;
  route?: CodexSubagentRoute;
};

export type RegisterPendingApprovalInput = Omit<PendingApprovalEntry, "request"> & {
  request: PendingApprovalRequestProjection;
};

export type RegisterPendingQuestionInput = Omit<PendingQuestionEntry, "request"> & {
  request: PendingQuestionRequestProjection;
};

export type PendingInputRegistration<Entry> = {
  entry: Entry;
  isNew: boolean;
};

export type PendingNativeRequest =
  | { kind: "approval"; entry: PendingApprovalEntry }
  | { kind: "question"; entry: PendingQuestionEntry };

type PendingEventEntry<Request> = {
  request: Request;
  route: CodexSubagentRoute;
};

export type PendingInputRouteApplication = {
  approvals: PendingEventEntry<AgentPendingApprovalRequest>[];
  questions: PendingEventEntry<AgentPendingQuestionRequest>[];
};

const newPendingRequestOccurrenceId = (): string => `pending-${crypto.randomUUID()}`;

const nativeRequestKey = (
  runtimeId: string,
  threadId: string,
  kind: "approval" | "question",
  nativeRequestId: CodexAppServerRequestId,
): string => JSON.stringify([runtimeId, threadId, kind, codexServerRequestKey(nativeRequestId)]);

type PendingEntry = PendingApprovalEntry | PendingQuestionEntry;

class PendingRequestStore<Entry extends PendingEntry> {
  private readonly entriesByRequestId = new Map<string, Entry>();
  private readonly requestIdByNativeKey = new Map<string, string>();
  private readonly ownerIndex = new Map<string, Set<string>>();
  private readonly mirrorIndex = new Map<string, Set<string>>();
  private readonly activeTurnsByRequestId = new Map<string, ActiveCodexTurn>();
  private readonly replyClaims = new Set<string>();

  constructor(private readonly kind: "approval" | "question") {}

  add(
    input: Omit<Entry, "request">,
    toEntry: (requestId: string) => Entry,
  ): PendingInputRegistration<Entry> {
    const existing = this.byNativeId(input.runtimeId, input.threadId, input.nativeRequest.id);
    if (existing) {
      return { entry: existing, isNew: false };
    }

    const requestId = newPendingRequestOccurrenceId();
    const entry = toEntry(requestId);
    this.entriesByRequestId.set(requestId, entry);
    this.requestIdByNativeKey.set(this.nativeKey(entry), requestId);
    this.addSessionRequestId(this.ownerIndex, entry.threadId, requestId);
    if (entry.route) {
      this.addSessionRequestId(this.mirrorIndex, entry.route.parentExternalSessionId, requestId);
    }
    return { entry, isNew: true };
  }

  get(requestId: string, runtimeId?: string): Entry | undefined {
    const entry = this.entriesByRequestId.get(requestId);
    return entry && (!runtimeId || entry.runtimeId === runtimeId) ? entry : undefined;
  }

  byNativeId(
    runtimeId: string,
    threadId: string,
    nativeRequestId: CodexAppServerRequestId,
  ): Entry | undefined {
    const requestId = this.requestIdByNativeKey.get(
      nativeRequestKey(runtimeId, threadId, this.kind, nativeRequestId),
    );
    return requestId ? this.entriesByRequestId.get(requestId) : undefined;
  }

  requireForSession(requestId: string, externalSessionId: string, runtimeId?: string): Entry {
    const entry = this.get(requestId, runtimeId);
    if (!entry) {
      throw new Error(`Unknown Codex ${this.kind} request '${requestId}'.`);
    }
    this.requireRequestSession(requestId, entry.threadId, externalSessionId, entry.route);
    return entry;
  }

  claimForSession(requestId: string, externalSessionId: string, runtimeId?: string): Entry {
    const entry = this.requireForSession(requestId, externalSessionId, runtimeId);
    if (this.replyClaims.has(requestId)) {
      throw new Error(`Codex ${this.kind} request '${requestId}' already has a reply in flight.`);
    }
    this.replyClaims.add(requestId);
    return entry;
  }

  releaseReplyClaim(requestId: string, runtimeId?: string): void {
    if (this.get(requestId, runtimeId)) {
      this.replyClaims.delete(requestId);
    }
  }

  requestsForSession(externalSessionId: string, runtimeId?: string): Entry["request"][] {
    return this.ownedBy(externalSessionId, runtimeId).map((entry) => entry.request);
  }

  ownedBy(externalSessionId: string, runtimeId?: string): Entry[] {
    return this.entriesForIndex(this.ownerIndex, externalSessionId, runtimeId);
  }

  applyRoute(route: CodexSubagentRoute): PendingEventEntry<Entry["request"]>[] {
    return this.ownedBy(route.childExternalSessionId)
      .filter((entry) => this.applyEntryRoute(entry, route))
      .map((entry) => ({ request: entry.request, route }));
  }

  bindActiveTurn(externalSessionId: string, activeTurn: ActiveCodexTurn): void {
    const { runtimeId } = activeTurn.session;
    for (const entry of [
      ...this.ownedBy(externalSessionId, runtimeId),
      ...this.entriesForIndex(this.mirrorIndex, externalSessionId, runtimeId),
    ]) {
      this.activeTurnsByRequestId.set(entry.request.requestId, activeTurn);
    }
  }

  resolve(requestId: string, runtimeId?: string): ActiveCodexTurn | undefined {
    const entry = this.get(requestId, runtimeId);
    if (!entry) {
      return undefined;
    }
    const activeTurn = this.activeTurnsByRequestId.get(requestId);
    this.entriesByRequestId.delete(requestId);
    this.requestIdByNativeKey.delete(this.nativeKey(entry));
    this.activeTurnsByRequestId.delete(requestId);
    this.replyClaims.delete(requestId);
    this.deleteSessionRequestId(this.ownerIndex, requestId);
    this.deleteSessionRequestId(this.mirrorIndex, requestId);
    return activeTurn;
  }

  clearSession(externalSessionId: string, runtimeId?: string): void {
    const mirrored = this.entriesForIndex(this.mirrorIndex, externalSessionId, runtimeId);
    for (const entry of this.ownedBy(externalSessionId, runtimeId)) {
      this.resolve(entry.request.requestId);
    }
    for (const { request } of mirrored) {
      const { requestId } = request;
      if (this.activeTurnsByRequestId.get(requestId)?.session.threadId === externalSessionId) {
        this.activeTurnsByRequestId.delete(requestId);
      }
      this.deleteSessionRequestId(this.mirrorIndex, requestId);
    }
  }

  clearRuntime(runtimeId: string): void {
    for (const requestId of this.entriesByRequestId.keys()) {
      this.resolve(requestId, runtimeId);
    }
  }

  private nativeKey(entry: Entry): string {
    return nativeRequestKey(entry.runtimeId, entry.threadId, this.kind, entry.nativeRequest.id);
  }

  private entriesForIndex(
    index: Map<string, Set<string>>,
    externalSessionId: string,
    runtimeId?: string,
  ): Entry[] {
    return [...(index.get(externalSessionId) ?? [])]
      .map((requestId) => this.get(requestId, runtimeId))
      .filter((entry): entry is Entry => entry !== undefined);
  }

  private addSessionRequestId(
    index: Map<string, Set<string>>,
    threadId: string,
    requestId: string,
  ): void {
    const requestIds = index.get(threadId) ?? new Set();
    requestIds.add(requestId);
    index.set(threadId, requestIds);
  }

  private deleteSessionRequestId(index: Map<string, Set<string>>, requestId: string): void {
    for (const [threadId, requestIds] of index) {
      requestIds.delete(requestId);
      if (requestIds.size === 0) {
        index.delete(threadId);
      }
    }
  }

  private applyEntryRoute(entry: Entry, route: CodexSubagentRoute): boolean {
    if (route.runtimeId !== entry.runtimeId) {
      return false;
    }
    if (entry.threadId !== route.childExternalSessionId) {
      return false;
    }
    const { requestId } = entry.request;
    if (entry.route && !sameCodexSubagentRoute(entry.route, route)) {
      throw new Error(
        `Codex ${this.kind} request '${requestId}' already has route '${entry.route.parentExternalSessionId}' -> '${entry.route.childExternalSessionId}', not '${route.parentExternalSessionId}' -> '${route.childExternalSessionId}'.`,
      );
    }

    const wasMirrored =
      this.mirrorIndex.get(route.parentExternalSessionId)?.has(requestId) ?? false;
    entry.route = route;
    this.addSessionRequestId(this.mirrorIndex, route.parentExternalSessionId, requestId);
    return !wasMirrored;
  }

  private requireRequestSession(
    requestId: string,
    ownerSessionId: string,
    externalSessionId: string,
    route: CodexSubagentRoute | undefined,
  ): void {
    if (ownerSessionId === externalSessionId) {
      return;
    }
    if (
      route &&
      route.childExternalSessionId === ownerSessionId &&
      route.parentExternalSessionId === externalSessionId
    ) {
      return;
    }
    throw new Error(
      `Codex ${this.kind} request '${requestId}' belongs to session '${ownerSessionId}', not '${externalSessionId}'.`,
    );
  }
}

export class CodexPendingInputState {
  readonly approvals = new PendingRequestStore<PendingApprovalEntry>("approval");
  readonly questions = new PendingRequestStore<PendingQuestionEntry>("question");

  addApproval(input: RegisterPendingApprovalInput): PendingInputRegistration<PendingApprovalEntry> {
    return this.approvals.add(input, (requestId) => ({
      ...input,
      request: { ...input.request, requestId, requestInstanceId: requestId },
    }));
  }

  addQuestion(input: RegisterPendingQuestionInput): PendingInputRegistration<PendingQuestionEntry> {
    return this.questions.add(input, (requestId) => ({
      ...input,
      request: { ...input.request, requestId, requestInstanceId: requestId },
    }));
  }

  nativeRequest(
    runtimeId: string,
    threadId: string,
    requestId: CodexAppServerRequestId,
  ): PendingNativeRequest | undefined {
    const approval = this.approvals.byNativeId(runtimeId, threadId, requestId);
    const question = this.questions.byNativeId(runtimeId, threadId, requestId);
    if (approval && question) {
      throw new Error(
        `Codex native request '${String(requestId)}' is ambiguous for runtime '${runtimeId}' and session '${threadId}'.`,
      );
    }
    if (approval) {
      return { kind: "approval", entry: approval };
    }
    return question ? { kind: "question", entry: question } : undefined;
  }

  applyRouteToPendingInput(route: CodexSubagentRoute): PendingInputRouteApplication {
    return {
      approvals: this.approvals.applyRoute(route),
      questions: this.questions.applyRoute(route),
    };
  }

  bindActiveTurn(externalSessionId: string, activeTurn: ActiveCodexTurn): void {
    this.approvals.bindActiveTurn(externalSessionId, activeTurn);
    this.questions.bindActiveTurn(externalSessionId, activeTurn);
  }

  /**
   * The native requests that a thread owns. With a turn ID, only the requests of that turn and
   * the requests without a turn.
   */
  nativeRequestsOfThread(
    runtimeId: string,
    threadId: string,
    turnId?: string,
  ): CodexServerRequestRecord[] {
    const entries = [
      ...this.approvals.ownedBy(threadId, runtimeId),
      ...this.questions.ownedBy(threadId, runtimeId),
    ];
    return entries
      .map((entry) => entry.nativeRequest)
      .filter((request) => {
        if (turnId === undefined) return true;
        const requestTurnId = codexServerRequestTurnId(request);
        return requestTurnId === null || requestTurnId === turnId;
      });
  }

  clearSession(externalSessionId: string, runtimeId?: string): void {
    this.approvals.clearSession(externalSessionId, runtimeId);
    this.questions.clearSession(externalSessionId, runtimeId);
  }

  clearRuntime(runtimeId: string): void {
    this.approvals.clearRuntime(runtimeId);
    this.questions.clearRuntime(runtimeId);
  }
}
