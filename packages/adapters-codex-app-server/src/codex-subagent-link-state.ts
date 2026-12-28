import type { AgentStreamPart, AgentSubagentStatus } from "@openducktor/core";
import type { CodexToolTimingFields } from "./codex-tool-timing";

type CodexSubagentPart = Extract<AgentStreamPart, { kind: "subagent" }>;

export type CodexSubagentRoute = {
  runtimeId: string;
  parentExternalSessionId: string;
  childExternalSessionId: string;
  subagentCorrelationKey: string;
};

type CodexSubagentRouteEventFieldSet = {
  parentExternalSessionId?: string;
  childExternalSessionId?: string;
  subagentCorrelationKey?: string;
};

export const codexSubagentRouteEventFields = (
  route: CodexSubagentRoute | null | undefined,
): CodexSubagentRouteEventFieldSet => {
  if (!route) {
    return {};
  }

  return {
    parentExternalSessionId: route.parentExternalSessionId,
    childExternalSessionId: route.childExternalSessionId,
    subagentCorrelationKey: route.subagentCorrelationKey,
  };
};

/** The sources of the display names of a subagent. Each update fills only the sources it knows. */
export type CodexSubagentNames = {
  /** The prompt of a collab `spawnAgent` call. */
  spawnPrompt?: string;
  /** The last segment of the agent path, which the parent chose with `task_name`. */
  taskName?: string;
  /** The `name` of the child thread. */
  threadName?: string;
  agentNickname?: string;
  agentRole?: string;
};

export type CodexSubagentLinkInput = CodexToolTimingFields & {
  runtimeId: string;
  parentThreadId: string;
  childThreadId?: string;
  itemId: string;
  status: AgentSubagentStatus;
  prompt?: string;
  names?: CodexSubagentNames;
  responsePreview?: string;
  error?: string;
  preferItemCorrelationKey?: boolean;
  allowStatusRestart?: boolean;
};

type CodexStoredSubagentLink = {
  runtimeId: string;
  parentThreadId: string;
  childThreadId?: string;
  correlationKey: string;
  status: AgentSubagentStatus;
  prompt?: string;
  names?: CodexSubagentNames;
  responsePreview?: string;
  error?: string;
  startedAtMs?: number;
  endedAtMs?: number;
};

type CodexSubagentRouteListener = (route: CodexSubagentRoute) => void;

const scopedKey = (runtimeId: string, ...parts: string[]): string =>
  [runtimeId, ...parts].join("\u0000");

const parentThreadKey = (runtimeId: string, parentThreadId: string): string =>
  scopedKey(runtimeId, parentThreadId);

const childThreadKey = (runtimeId: string, childThreadId: string): string =>
  scopedKey(runtimeId, childThreadId);

const defaultCorrelationKey = (input: CodexSubagentLinkInput): string => {
  const linkId = (!input.preferItemCorrelationKey && input.childThreadId) || input.itemId;
  return `codex-subagent:${input.parentThreadId}:${linkId}`;
};

/** The last segment of a Codex agent path, such as `review_code` of `/root/review_code`. */
export const codexSubagentTaskName = (agentPath: string | null | undefined): string | undefined =>
  agentPath?.split("/").at(-1) || undefined;

type CodexAgentNameSource = {
  agentNickname?: string | null | undefined;
  agentRole?: string | null | undefined;
};

/** The nickname and the role of a child thread, from the thread, else from its spawn source. */
export const codexSubagentAgentNames = (
  thread: CodexAgentNameSource,
  source: CodexAgentNameSource | null | undefined,
): Pick<CodexSubagentNames, "agentNickname" | "agentRole"> => {
  const agentNickname = thread.agentNickname ?? source?.agentNickname;
  const agentRole = thread.agentRole ?? source?.agentRole;
  return { ...(agentNickname && { agentNickname }), ...(agentRole && { agentRole }) };
};

const SUBAGENT_DESCRIPTION_MAX_LENGTH = 140;

const subagentDescription = (text: string | undefined): string | undefined => {
  const normalized = text?.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return undefined;
  }
  if (normalized.length <= SUBAGENT_DESCRIPTION_MAX_LENGTH) {
    return normalized;
  }
  return `${normalized.slice(0, SUBAGENT_DESCRIPTION_MAX_LENGTH - 3).trimEnd()}...`;
};

const subagentNameFields = (
  names: CodexSubagentNames | undefined,
): Pick<CodexSubagentPart, "description" | "agent"> => {
  const fields: Pick<CodexSubagentPart, "description" | "agent"> = {};
  const description =
    subagentDescription(names?.spawnPrompt) ??
    subagentDescription(names?.taskName) ??
    subagentDescription(names?.threadName);
  if (description) {
    fields.description = description;
  }
  const nickname = names?.agentNickname;
  const role = names?.agentRole;
  const agent = nickname && role ? `${nickname} (${role})` : (nickname ?? role);
  if (agent) {
    fields.agent = agent;
  }
  return fields;
};

export const SUBAGENT_STATUS_PRECEDENCE = {
  pending: 0,
  running: 1,
  cancelled: 2,
  completed: 3,
  error: 4,
} satisfies Record<AgentSubagentStatus, number>;

export const isTerminalSubagentStatus = (status: AgentSubagentStatus): boolean =>
  status === "completed" || status === "cancelled" || status === "error";

const isPreviousRunTerminalUpdate = (
  existing: CodexStoredSubagentLink | undefined,
  input: CodexSubagentLinkInput,
): boolean =>
  existing?.status === "running" &&
  isTerminalSubagentStatus(input.status) &&
  existing.startedAtMs !== undefined &&
  input.endedAtMs !== undefined &&
  input.endedAtMs < existing.startedAtMs;

const isExplicitRunningRestart = (
  existing: CodexStoredSubagentLink | undefined,
  input: CodexSubagentLinkInput,
): boolean => {
  if (
    input.allowStatusRestart !== true ||
    input.status !== "running" ||
    !existing ||
    !isTerminalSubagentStatus(existing.status) ||
    input.startedAtMs === undefined
  ) {
    return false;
  }
  let lifecycleBoundaryMs = existing.endedAtMs;
  if (lifecycleBoundaryMs === undefined && existing.status === "completed") {
    lifecycleBoundaryMs = existing.startedAtMs;
  }
  return lifecycleBoundaryMs !== undefined && input.startedAtMs > lifecycleBoundaryMs;
};

const resolveStatus = (
  existing: CodexStoredSubagentLink | undefined,
  input: CodexSubagentLinkInput,
): AgentSubagentStatus => {
  if (!existing) {
    return input.status;
  }
  if (isExplicitRunningRestart(existing, input)) {
    return "running";
  }
  if (isPreviousRunTerminalUpdate(existing, input)) {
    return "running";
  }
  return SUBAGENT_STATUS_PRECEDENCE[input.status] > SUBAGENT_STATUS_PRECEDENCE[existing.status]
    ? input.status
    : existing.status;
};

const routeFromLink = (link: CodexStoredSubagentLink): CodexSubagentRoute | null => {
  if (!link.childThreadId) {
    return null;
  }

  return {
    runtimeId: link.runtimeId,
    parentExternalSessionId: link.parentThreadId,
    childExternalSessionId: link.childThreadId,
    subagentCorrelationKey: link.correlationKey,
  };
};

export const sameCodexSubagentRoute = (
  previous: CodexSubagentRoute | null,
  next: CodexSubagentRoute | null,
): boolean =>
  previous?.runtimeId === next?.runtimeId &&
  previous?.parentExternalSessionId === next?.parentExternalSessionId &&
  previous?.childExternalSessionId === next?.childExternalSessionId &&
  previous?.subagentCorrelationKey === next?.subagentCorrelationKey;

export class CodexSubagentLinkState {
  private readonly linksByParentKey = new Map<string, Map<string, CodexStoredSubagentLink>>();
  private readonly linksByChildThreadId = new Map<string, CodexStoredSubagentLink>();
  private readonly linksByCorrelationKey = new Map<string, CodexStoredSubagentLink>();
  private readonly provisionalByParentKey = new Map<string, Map<string, CodexStoredSubagentLink>>();
  private readonly snapshotListeners = new Set<CodexSubagentRouteListener>();

  onSnapshotChanged(listener: CodexSubagentRouteListener): void {
    this.snapshotListeners.add(listener);
  }

  private readonly routeListeners = new Set<CodexSubagentRouteListener>();

  onRouteLearned(listener: CodexSubagentRouteListener): void {
    this.routeListeners.add(listener);
  }

  upsertLink(input: CodexSubagentLinkInput): CodexSubagentPart {
    const previousRoute = input.childThreadId
      ? this.routeForChild(input.childThreadId, input.runtimeId)
      : null;
    const parentKey = parentThreadKey(input.runtimeId, input.parentThreadId);
    const parentItemKey = input.itemId;
    const existingProvisional = this.provisionalByParentKey.get(parentKey)?.get(parentItemKey);
    const existingByChildThreadId = input.childThreadId
      ? this.linksByChildThreadId.get(childThreadKey(input.runtimeId, input.childThreadId))
      : undefined;
    if (
      existingByChildThreadId &&
      existingByChildThreadId.parentThreadId !== input.parentThreadId
    ) {
      throw new Error(
        `Codex child thread '${input.childThreadId}' is already linked to parent '${existingByChildThreadId.parentThreadId}', not '${input.parentThreadId}'.`,
      );
    }
    const correlationKey =
      existingByChildThreadId?.correlationKey ??
      existingProvisional?.correlationKey ??
      defaultCorrelationKey(input);
    const existing =
      existingByChildThreadId ??
      existingProvisional ??
      this.linksByCorrelationKey.get(scopedKey(input.runtimeId, correlationKey));
    const isExplicitRunningTransition = isExplicitRunningRestart(existing, input);
    const isPreviousRunUpdate = isPreviousRunTerminalUpdate(existing, input);
    const status = resolveStatus(existing, input);
    const childThreadId = input.childThreadId ?? existing?.childThreadId;
    const prompt = input.prompt ?? existing?.prompt;
    const names = { ...existing?.names, ...input.names };
    let error: string | undefined;
    if (isExplicitRunningTransition) {
      error = input.error;
    } else if (isPreviousRunUpdate) {
      error = existing?.error;
    } else {
      error = input.error ?? existing?.error;
    }
    const isRejectedRunningTransition = input.status === "running" && status !== "running";
    // A run keeps its first start. Only an explicit restart begins a new run.
    let startedAtMs: number | undefined;
    if (isExplicitRunningTransition) {
      startedAtMs = input.startedAtMs;
    } else if (
      isPreviousRunUpdate ||
      isRejectedRunningTransition ||
      input.startedAtMs === undefined
    ) {
      startedAtMs = existing?.startedAtMs;
    } else {
      startedAtMs = Math.min(input.startedAtMs, existing?.startedAtMs ?? input.startedAtMs);
    }
    // A run keeps its first end. A later call, such as `closeAgent`, does not extend it.
    let endedAtMs: number | undefined;
    if (isExplicitRunningTransition || isPreviousRunUpdate) {
      endedAtMs = undefined;
    } else if (existing && isTerminalSubagentStatus(existing.status)) {
      endedAtMs = existing.endedAtMs ?? input.endedAtMs;
    } else {
      endedAtMs = input.endedAtMs ?? existing?.endedAtMs;
    }
    const link: CodexStoredSubagentLink = {
      runtimeId: input.runtimeId,
      parentThreadId: input.parentThreadId,
      correlationKey,
      status,
      names,
    };
    if (childThreadId) {
      link.childThreadId = childThreadId;
    }
    if (prompt) {
      link.prompt = prompt;
    }
    const responsePreview = input.responsePreview ?? existing?.responsePreview;
    if (status === "completed" && responsePreview) {
      link.responsePreview = responsePreview;
    }
    if (error) {
      link.error = error;
    }
    if (startedAtMs !== undefined) {
      link.startedAtMs = startedAtMs;
    }
    if (endedAtMs !== undefined) {
      link.endedAtMs = endedAtMs;
    }
    this.storeLink(link, parentItemKey);
    const route = routeFromLink(link);
    if (route && (!sameCodexSubagentRoute(previousRoute, route) || existing?.status !== status)) {
      for (const listener of this.snapshotListeners) {
        listener(route);
      }
    }
    if (route && !sameCodexSubagentRoute(previousRoute, route)) {
      this.emitRouteLearned(route);
    }
    return this.toPart(link);
  }

  routeForChild(childThreadId: string, runtimeId: string): CodexSubagentRoute | null {
    const link = this.linksByChildThreadId.get(childThreadKey(runtimeId, childThreadId));
    return link ? routeFromLink(link) : null;
  }

  statusForChild(childThreadId: string, runtimeId: string): AgentSubagentStatus | null {
    return this.linksByChildThreadId.get(childThreadKey(runtimeId, childThreadId))?.status ?? null;
  }

  failUnlinkedSpawnsForParent(
    parentThreadId: string,
    runtimeId: string,
    error: string,
  ): CodexSubagentPart[] {
    const failedParts: CodexSubagentPart[] = [];
    const provisionalLinks = this.provisionalByParentKey.get(
      parentThreadKey(runtimeId, parentThreadId),
    );
    if (!provisionalLinks) {
      return failedParts;
    }
    for (const [parentItemKey, link] of provisionalLinks) {
      if (link.childThreadId || link.status === "cancelled" || link.status === "error") {
        continue;
      }
      const failedLink: CodexStoredSubagentLink = {
        ...link,
        status: "error",
        error,
      };
      provisionalLinks.set(parentItemKey, failedLink);
      this.linksByCorrelationKey.set(
        scopedKey(failedLink.runtimeId, failedLink.correlationKey),
        failedLink,
      );
      failedParts.push(this.toPart(failedLink));
    }
    return failedParts;
  }

  routesForParent(parentThreadId: string, runtimeId: string): CodexSubagentRoute[] {
    const links = this.linksByParentKey.get(parentThreadKey(runtimeId, parentThreadId));
    return [...(links?.values() ?? [])].map(routeFromLink).filter((route) => route !== null);
  }

  descendantRoutesForParent(
    parentThreadId: string,
    runtimeId: string,
    shouldDescend: (route: CodexSubagentRoute) => boolean,
  ): CodexSubagentRoute[] {
    const descendants: CodexSubagentRoute[] = [];
    const pendingParentThreadIds = [parentThreadId];
    const visitedThreadIds = new Set(pendingParentThreadIds);
    while (pendingParentThreadIds.length > 0) {
      const currentParentThreadId = pendingParentThreadIds.pop();
      if (!currentParentThreadId) {
        continue;
      }
      for (const route of this.routesForParent(currentParentThreadId, runtimeId)) {
        const childThreadId = route.childExternalSessionId;
        if (visitedThreadIds.has(childThreadId)) {
          continue;
        }
        visitedThreadIds.add(childThreadId);
        if (!shouldDescend(route)) {
          continue;
        }
        descendants.push(route);
        pendingParentThreadIds.push(childThreadId);
      }
    }
    return descendants;
  }

  clearSession(externalSessionId: string, runtimeId?: string): void {
    const linksToClear = new Set<CodexStoredSubagentLink>();
    if (runtimeId !== undefined) {
      for (const link of this.linksByParentKey
        .get(parentThreadKey(runtimeId, externalSessionId))
        ?.values() ?? []) {
        linksToClear.add(link);
      }
      for (const link of this.provisionalByParentKey
        .get(parentThreadKey(runtimeId, externalSessionId))
        ?.values() ?? []) {
        linksToClear.add(link);
      }
      const childLink = this.linksByChildThreadId.get(childThreadKey(runtimeId, externalSessionId));
      if (childLink) {
        linksToClear.add(childLink);
      }
    } else {
      for (const link of this.linksByCorrelationKey.values()) {
        if (link.parentThreadId === externalSessionId) {
          linksToClear.add(link);
        }
      }
      for (const link of this.linksByChildThreadId.values()) {
        if (link.childThreadId === externalSessionId) {
          linksToClear.add(link);
        }
      }
    }
    for (const link of linksToClear) {
      this.deleteLink(link);
    }
  }

  clearRuntime(runtimeId: string): void {
    const linksToClear = new Set<CodexStoredSubagentLink>();
    for (const link of this.linksByCorrelationKey.values()) {
      if (link.runtimeId === runtimeId) {
        linksToClear.add(link);
      }
    }
    for (const link of linksToClear) {
      this.deleteLink(link);
    }
  }

  private emitRouteLearned(route: CodexSubagentRoute): void {
    for (const listener of this.routeListeners) {
      listener(route);
    }
  }

  private storeLink(link: CodexStoredSubagentLink, parentItemKey: string): void {
    const parentKey = parentThreadKey(link.runtimeId, link.parentThreadId);
    const provisionalLinks =
      this.provisionalByParentKey.get(parentKey) ?? new Map<string, CodexStoredSubagentLink>();
    const displacedProvisional = provisionalLinks.get(parentItemKey);
    if (displacedProvisional && displacedProvisional.correlationKey !== link.correlationKey) {
      const displacedCorrelationKey = scopedKey(
        displacedProvisional.runtimeId,
        displacedProvisional.correlationKey,
      );
      if (this.linksByCorrelationKey.get(displacedCorrelationKey) === displacedProvisional) {
        this.linksByCorrelationKey.delete(displacedCorrelationKey);
      }
    }
    this.linksByCorrelationKey.set(scopedKey(link.runtimeId, link.correlationKey), link);
    if (!link.childThreadId || displacedProvisional) {
      provisionalLinks.set(parentItemKey, link);
      this.provisionalByParentKey.set(parentKey, provisionalLinks);
    }
    if (!link.childThreadId) {
      return;
    }
    const linkedChildren =
      this.linksByParentKey.get(parentKey) ?? new Map<string, CodexStoredSubagentLink>();
    linkedChildren.set(link.childThreadId, link);
    this.linksByParentKey.set(parentKey, linkedChildren);
    this.linksByChildThreadId.set(childThreadKey(link.runtimeId, link.childThreadId), link);
  }

  private deleteLink(link: CodexStoredSubagentLink): void {
    const parentKey = parentThreadKey(link.runtimeId, link.parentThreadId);
    this.linksByCorrelationKey.delete(scopedKey(link.runtimeId, link.correlationKey));
    if (link.childThreadId) {
      const linkedChildren = this.linksByParentKey.get(parentKey);
      linkedChildren?.delete(link.childThreadId);
      if (linkedChildren?.size === 0) {
        this.linksByParentKey.delete(parentKey);
      }
      this.linksByChildThreadId.delete(childThreadKey(link.runtimeId, link.childThreadId));
    }
    const provisionalLinks = this.provisionalByParentKey.get(parentKey);
    for (const [key, provisional] of provisionalLinks ?? []) {
      if (provisional.correlationKey === link.correlationKey) {
        provisionalLinks?.delete(key);
      }
    }
    if (provisionalLinks?.size === 0) {
      this.provisionalByParentKey.delete(parentKey);
    }
  }

  private toPart(link: CodexStoredSubagentLink): CodexSubagentPart {
    const part: CodexSubagentPart = {
      kind: "subagent",
      messageId: link.correlationKey,
      partId: link.correlationKey,
      correlationKey: link.correlationKey,
      status: link.status,
      ...subagentNameFields(link.names),
    };
    if (link.prompt) {
      part.prompt = link.prompt;
    }
    if (link.responsePreview) {
      part.responsePreview = link.responsePreview;
    }
    if (link.error) {
      part.error = link.error;
    }
    if (link.childThreadId) {
      part.externalSessionId = link.childThreadId;
    }
    if (link.startedAtMs !== undefined) {
      part.startedAtMs = link.startedAtMs;
    }
    if (link.endedAtMs !== undefined) {
      part.endedAtMs = link.endedAtMs;
    }
    return part;
  }
}
