import type { AgentStreamPart, AgentSubagentStatus } from "@openducktor/core";
import type {
  CodexAppServerCollabAgentTool,
  CodexAppServerSubAgentActivityKind,
} from "@openducktor/contracts";
import type { CodexSubAgentSourceMetadata, CodexThreadSnapshot } from "./codex-app-server-threads";
import type { CodexToolTimingFields } from "./codex-tool-timing";

type CodexSubagentPart = Extract<AgentStreamPart, { kind: "subagent" }>;

export type CodexSubagentRoute = {
  runtimeId?: string;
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
  runtimeId?: string;
  parentThreadId: string;
  childThreadId?: string;
  itemId: string;
  status: AgentSubagentStatus;
  prompt?: string;
  names?: CodexSubagentNames;
  responsePreview?: string;
  error?: string;
  metadata?: CodexSubagentLinkMetadata;
  executionMode?: "background";
  preferItemCorrelationKey?: boolean;
  allowStatusRestart?: boolean;
};

type CodexSubagentLinkMetadata = {
  codexThread?: {
    parentThreadId: string;
    childThreadId: string;
    agentNickname?: string;
    agentRole?: string;
    subAgentSource?: CodexSubAgentSourceMetadata;
  };
  codexSubagent?:
    | {
        source: "collabAgentToolCall";
        itemId: string;
        tool: CodexAppServerCollabAgentTool;
        parentThreadId: string;
        childThreadId?: string;
      }
    | {
        source: "subAgentActivity";
        itemId: string;
        kind: CodexAppServerSubAgentActivityKind;
        parentThreadId: string;
        childThreadId: string;
        agentPath: string;
      };
};

type CodexStoredSubagentLink = {
  runtimeId?: string;
  parentThreadId: string;
  childThreadId?: string;
  correlationKey: string;
  status: AgentSubagentStatus;
  prompt?: string;
  names?: CodexSubagentNames;
  responsePreview?: string;
  error?: string;
  metadata?: CodexSubagentLinkMetadata;
  executionMode?: "background";
  startedAtMs?: number;
  endedAtMs?: number;
};

type CodexSubagentRouteListener = (route: CodexSubagentRoute) => void;

const scopedKey = (runtimeId: string | undefined, ...parts: string[]): string =>
  [runtimeId ?? "", ...parts].join("\u0000");

const parentThreadKey = (runtimeId: string | undefined, parentThreadId: string): string =>
  scopedKey(runtimeId, parentThreadId);

const childThreadKey = (runtimeId: string | undefined, childThreadId: string): string =>
  scopedKey(runtimeId, childThreadId);

const linkedCorrelationKey = (parentThreadId: string, childThreadId: string): string =>
  `codex-subagent:${parentThreadId}:${childThreadId}`;

const provisionalCorrelationKey = (parentThreadId: string, itemId: string): string =>
  `codex-subagent:${parentThreadId}:${itemId}`;

const defaultCorrelationKey = (input: CodexSubagentLinkInput): string => {
  if (!input.childThreadId || input.preferItemCorrelationKey) {
    return provisionalCorrelationKey(input.parentThreadId, input.itemId);
  }
  return linkedCorrelationKey(input.parentThreadId, input.childThreadId);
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

const STATUS_PRECEDENCE = {
  pending: 0,
  running: 1,
  cancelled: 2,
  completed: 3,
  error: 4,
} satisfies Record<AgentSubagentStatus, number>;

const isTerminalStatus = (status: AgentSubagentStatus): boolean =>
  status === "completed" || status === "cancelled" || status === "error";

const isPreviousRunTerminalUpdate = (
  existing: CodexStoredSubagentLink | undefined,
  input: CodexSubagentLinkInput,
): boolean =>
  existing?.status === "running" &&
  isTerminalStatus(input.status) &&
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
    !isTerminalStatus(existing.status) ||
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
  return STATUS_PRECEDENCE[input.status] > STATUS_PRECEDENCE[existing.status]
    ? input.status
    : existing.status;
};

class CodexSubagentLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodexSubagentLinkError";
  }
}

const mergeDefined = <T extends object>(
  existing: T | undefined,
  incoming: T | undefined,
): T | undefined => {
  if (existing && incoming) {
    return { ...existing, ...incoming };
  }
  return incoming ?? existing;
};

const routeFromLink = (link: CodexStoredSubagentLink): CodexSubagentRoute | null => {
  if (!link.childThreadId) {
    return null;
  }

  const route: CodexSubagentRoute = {
    parentExternalSessionId: link.parentThreadId,
    childExternalSessionId: link.childThreadId,
    subagentCorrelationKey: link.correlationKey,
  };

  if (link.runtimeId) {
    route.runtimeId = link.runtimeId;
  }

  return route;
};

const sameRoute = (previous: CodexSubagentRoute | null, next: CodexSubagentRoute | null): boolean =>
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

  onSnapshotChanged(listener: CodexSubagentRouteListener): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  private readonly routeListeners = new Set<CodexSubagentRouteListener>();

  onRouteLearned(listener: CodexSubagentRouteListener): () => void {
    this.routeListeners.add(listener);
    return () => {
      this.routeListeners.delete(listener);
    };
  }

  recordThread(thread: CodexThreadSnapshot, runtimeId?: string): void {
    const parentThreadIds = [thread.parentThreadId, thread.subAgentSource?.parentThreadId].filter(
      (parentThreadId): parentThreadId is string => Boolean(parentThreadId),
    );
    const uniqueParentThreadIds = new Set(parentThreadIds);
    if (uniqueParentThreadIds.size > 1) {
      throw new CodexSubagentLinkError(
        `Codex child thread '${thread.id}' has conflicting parent metadata: ${parentThreadIds.join(
          ", ",
        )}.`,
      );
    }
    const parentThreadId = parentThreadIds[0];
    if (!parentThreadId || parentThreadId === thread.id) {
      return;
    }
    const taskName = codexSubagentTaskName(thread.subAgentSource?.agentPath);
    const names: CodexSubagentNames = {
      ...(taskName && { taskName }),
      ...codexSubagentAgentNames(thread, thread.subAgentSource),
    };
    const existing = this.linkForChild(thread.id, runtimeId);
    const isActive = thread.status.classification !== "idle";
    let status: AgentSubagentStatus;
    if (isActive) {
      status = "running";
    } else {
      status = existing?.status === "cancelled" ? "cancelled" : "completed";
    }
    const codexThreadMetadata: NonNullable<CodexSubagentLinkMetadata["codexThread"]> = {
      parentThreadId,
      childThreadId: thread.id,
    };
    const link: CodexSubagentLinkInput = {
      parentThreadId,
      childThreadId: thread.id,
      itemId: thread.id,
      status,
      allowStatusRestart: isActive,
      names,
      metadata: {
        codexThread: codexThreadMetadata,
      },
    };
    if (runtimeId) {
      link.runtimeId = runtimeId;
    }
    if (thread.updatedAtMs !== null) {
      if (isActive) link.startedAtMs = thread.updatedAtMs;
      else link.endedAtMs = thread.updatedAtMs;
    }
    if (thread.agentNickname) {
      codexThreadMetadata.agentNickname = thread.agentNickname;
    }
    if (thread.agentRole) {
      codexThreadMetadata.agentRole = thread.agentRole;
    }
    if (thread.subAgentSource) {
      codexThreadMetadata.subAgentSource = thread.subAgentSource;
    }
    this.upsertLink(link);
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
      input.childThreadId &&
      existingByChildThreadId &&
      existingByChildThreadId.parentThreadId !== input.parentThreadId
    ) {
      throw new CodexSubagentLinkError(
        `Codex child thread '${input.childThreadId}' is already linked to parent '${existingByChildThreadId.parentThreadId}', not '${input.parentThreadId}'.`,
      );
    }
    const existingLinked = input.childThreadId
      ? (this.linksByParentKey.get(parentKey)?.get(input.childThreadId) ?? existingByChildThreadId)
      : undefined;
    const correlationKey =
      existingLinked?.correlationKey ??
      existingProvisional?.correlationKey ??
      defaultCorrelationKey(input);
    const existing =
      existingLinked ??
      existingProvisional ??
      this.linksByCorrelationKey.get(scopedKey(input.runtimeId, correlationKey));
    const isExplicitRunningTransition = isExplicitRunningRestart(existing, input);
    const isPreviousRunUpdate = isPreviousRunTerminalUpdate(existing, input);
    const status = resolveStatus(existing, input);
    const childThreadId = input.childThreadId ?? existing?.childThreadId;
    const prompt = input.prompt ?? existing?.prompt;
    const names = mergeDefined(existing?.names, input.names);
    let error: string | undefined;
    if (isExplicitRunningTransition) {
      error = input.error;
    } else if (isPreviousRunUpdate) {
      error = existing?.error;
    } else {
      error = input.error ?? existing?.error;
    }
    const metadata = mergeDefined(existing?.metadata, input.metadata);
    const executionMode = input.executionMode ?? existing?.executionMode;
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
    } else if (existing && isTerminalStatus(existing.status)) {
      endedAtMs = existing.endedAtMs ?? input.endedAtMs;
    } else {
      endedAtMs = input.endedAtMs ?? existing?.endedAtMs;
    }
    const link: CodexStoredSubagentLink = {
      parentThreadId: input.parentThreadId,
      correlationKey,
      status,
    };
    if (input.runtimeId) {
      link.runtimeId = input.runtimeId;
    }
    if (childThreadId) {
      link.childThreadId = childThreadId;
    }
    if (prompt) {
      link.prompt = prompt;
    }
    if (names) {
      link.names = names;
    }
    const responsePreview = input.responsePreview ?? existing?.responsePreview;
    if (status === "completed" && responsePreview) {
      link.responsePreview = responsePreview;
    }
    if (error) {
      link.error = error;
    }
    if (metadata) {
      link.metadata = metadata;
    }
    if (executionMode) {
      link.executionMode = executionMode;
    }
    if (startedAtMs !== undefined) {
      link.startedAtMs = startedAtMs;
    }
    if (endedAtMs !== undefined) {
      link.endedAtMs = endedAtMs;
    }
    this.storeLink(link, parentItemKey);
    const route = routeFromLink(link);
    if (route && (!sameRoute(previousRoute, route) || existing?.status !== status)) {
      for (const listener of this.snapshotListeners) {
        listener(route);
      }
    }
    if (route && !sameRoute(previousRoute, route)) {
      this.emitRouteLearned(route);
    }
    return this.toPart(link);
  }

  routeForChild(childThreadId: string, runtimeId?: string): CodexSubagentRoute | null {
    const link = this.linkForChild(childThreadId, runtimeId);
    if (!link?.childThreadId) {
      return null;
    }
    return routeFromLink(link);
  }

  statusForChild(childThreadId: string, runtimeId?: string): AgentSubagentStatus | null {
    return this.linkForChild(childThreadId, runtimeId)?.status ?? null;
  }

  failUnlinkedSpawnsForParent(
    parentThreadId: string,
    runtimeId: string | undefined,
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
      if (
        link.runtimeId !== runtimeId ||
        link.childThreadId ||
        link.status === "cancelled" ||
        link.status === "error"
      ) {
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

  routesForParent(parentThreadId: string, runtimeId?: string): CodexSubagentRoute[] {
    const routes: CodexSubagentRoute[] = [];
    const linkBuckets: Array<Map<string, CodexStoredSubagentLink>> = [];
    if (runtimeId !== undefined) {
      const runtimeLinks = this.linksByParentKey.get(parentThreadKey(runtimeId, parentThreadId));
      const unscopedLinks = this.linksByParentKey.get(parentThreadKey(undefined, parentThreadId));
      if (runtimeLinks) {
        linkBuckets.push(runtimeLinks);
      }
      if (unscopedLinks) {
        linkBuckets.push(unscopedLinks);
      }
    } else {
      for (const links of this.linksByParentKey.values()) {
        const link = links.values().next().value;
        if (link?.parentThreadId === parentThreadId) {
          linkBuckets.push(links);
        }
      }
    }
    for (const links of linkBuckets) {
      for (const link of links.values()) {
        const route = routeFromLink(link);
        if (route) {
          routes.push(route);
        }
      }
    }
    return routes;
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
      if (
        provisional.runtimeId === link.runtimeId &&
        provisional.correlationKey === link.correlationKey
      ) {
        provisionalLinks?.delete(key);
      }
    }
    if (provisionalLinks?.size === 0) {
      this.provisionalByParentKey.delete(parentKey);
    }
  }

  private linkForChild(
    childThreadId: string,
    runtimeId: string | undefined,
  ): CodexStoredSubagentLink | undefined {
    if (runtimeId) {
      return (
        this.linksByChildThreadId.get(childThreadKey(runtimeId, childThreadId)) ??
        this.linksByChildThreadId.get(childThreadKey(undefined, childThreadId))
      );
    }
    const unscoped = this.linksByChildThreadId.get(childThreadKey(undefined, childThreadId));
    if (unscoped) {
      return unscoped;
    }
    let match: CodexStoredSubagentLink | undefined;
    for (const link of this.linksByChildThreadId.values()) {
      if (link.childThreadId !== childThreadId) {
        continue;
      }
      if (match && match.correlationKey !== link.correlationKey) {
        throw new CodexSubagentLinkError(
          `Codex child thread '${childThreadId}' is linked in multiple runtimes; runtimeId is required to route it.`,
        );
      }
      match = link;
    }
    return match;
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
    if (link.executionMode) {
      part.executionMode = link.executionMode;
    }
    if (link.metadata) {
      part.metadata = link.metadata;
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
