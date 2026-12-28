// The task cards of the boards that the scenes show, compared with the footer that the app gives a
// card: its main action or its running session, the menu of the other actions, and the links to the
// saved sessions.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BoardData, CardData } from "./replicas/board/model";
import { TaskCard } from "./replicas/board/TaskCard";
import { LANES, type LaneId, ROLE_LABELS, ROLES } from "./replicas/vocabulary";
import { TASKS } from "./sample/tasks";
import { BOARD as MERGED_BOARD } from "./scenes/approve-merged/sample";
import { BOARD as AUTOPILOT_BOARD } from "./scenes/autopilot/sample";
import { BOARD as HERO_BOARD } from "./scenes/hero/sample";
import { PALETTE_BOARD } from "./scenes/palette/sample";
import { importProduct } from "./test-support/product-source";

type Workflow = { action: (id: string) => { label: string } };
type Task = { id: string; taskWorkflow: Workflow };
type Artifact = { present: boolean; verdict?: string };
type Footer = {
  leadingCoreAction: { label: string } | null;
  leadingActiveSession: { role: string } | null;
  shortcuts: readonly { label: string }[];
  actions: { primaryAction: string | null; secondaryActions: readonly string[] };
};

/** A session of a task, with the fields that the footer reads. */
type Session = {
  externalSessionId: string;
  runtimeKind: string;
  taskId: string;
  role: string;
  status: string;
  startedAt: string;
  activityState: string;
  sessionAssociation: { kind: string; workspaceId: string; taskId: string; role: string };
};
type FooterInputs = {
  task: Task;
  taskSessions: readonly Session[];
  historicalSessions: readonly Session[];
  hasActiveSession: boolean;
  activeSessionRole: string | undefined;
  taskActivityState: string;
  mergedTarget: string | undefined;
};
/** A task of the app, and the footer of its card. */
type CardFooter = { footer: Footer; task: Task };

// SAFETY: kanban-task-footer.ts exports this function, and a missing export fails the test.
const { getTaskFooter } = await importProduct<{
  getTaskFooter: (inputs: FooterInputs) => Footer;
}>("packages/frontend-core/src/tasks/board/kanban-task-footer.ts");
// SAFETY: the test support of the workflows exports these fixtures.
const { createTaskCardFixture, emptyArtifactSummary } = await importProduct<{
  createTaskCardFixture: (overrides: {
    id: string;
    issueType: string;
    status: string;
    artifactSummary: Record<string, Artifact>;
  }) => Task;
  emptyArtifactSummary: () => Record<string, Artifact>;
}>("packages/workflows/test-support/index.ts");
// SAFETY: task-presentation.ts exports this function, and a missing export fails the test.
const { taskActionLabel } = await importProduct<{
  taskActionLabel: (action: string, task: Task) => string;
}>("packages/workflows/src/task-presentation.ts");

const roleId = (label: string): string => {
  const role = ROLES.find((id) => ROLE_LABELS[id] === label);
  if (!role) throw new Error(`No role has the label ${label}.`);
  return role;
};

const session = (role: string, taskId: string, activityState: string): Session => ({
  externalSessionId: `${role}-1`,
  runtimeKind: "codex",
  taskId,
  role,
  status: "idle",
  startedAt: "2026-02-22T12:00:00.000Z",
  activityState,
  sessionAssociation: { kind: "workflow", workspaceId: "w", taskId, role },
});

/** The footer that the app gives the task of `card` in the lane `status`. */
function footerOf(card: CardData, status: LaneId): CardFooter {
  const saved = (card.links ?? []).map(roleId);
  const running = card.session && roleId(card.session.role);
  const artifacts = emptyArtifactSummary();
  if (saved.includes("spec")) artifacts.spec = { present: true };
  if (saved.includes("planner")) artifacts.plan = { present: true };
  if (saved.includes("qa"))
    artifacts.qaReport = { present: true, verdict: card.rejected ? "rejected" : "approved" };
  const task = createTaskCardFixture({
    id: card.task,
    issueType: TASKS[card.task].kind,
    status,
    artifactSummary: artifacts,
  });
  const waits = card.session?.status === "Waiting input";
  const footer = getTaskFooter({
    task,
    taskSessions: running ? [session(running, card.task, waits ? "waiting_input" : "running")] : [],
    historicalSessions: [...saved, ...(running ? [running] : [])].map((role) =>
      session(role, card.task, "idle"),
    ),
    hasActiveSession: running !== undefined,
    activeSessionRole: running,
    taskActivityState: waits ? "waiting_input" : running ? "active" : "idle",
    mergedTarget: card.merged ? "origin/main" : undefined,
  });
  return { footer, task };
}

const BOARDS = {
  hero: HERO_BOARD,
  palette: PALETTE_BOARD,
  autopilot: AUTOPILOT_BOARD,
  "approve-merged": MERGED_BOARD,
} as const satisfies Record<string, BoardData>;

const CARDS = Object.entries(BOARDS).flatMap(([scene, board]) =>
  LANES.flatMap((lane) =>
    (board[lane] ?? []).map((card: CardData) => ({ title: `${scene}: ${card.task}`, card, lane })),
  ),
);

describe("the task cards copied from the app", () => {
  test.each(CARDS)("$title shows the footer of the app", ({ card, lane }) => {
    const { footer, task } = footerOf(card, lane);
    const { leadingCoreAction, leadingActiveSession, actions, shortcuts } = footer;
    // A closed task keeps no action in the app.
    const action =
      leadingCoreAction?.label ??
      (actions.primaryAction ? taskActionLabel(actions.primaryAction, task) : undefined);
    expect(card.session ? roleId(card.session.role) : undefined).toBe(leadingActiveSession?.role);
    if (!card.session) expect<string | undefined>(card.action).toBe(action);
    expect<string[]>([...(card.links ?? [])]).toEqual(shortcuts.map(({ label }) => label));
    const markup = renderToStaticMarkup(createElement(TaskCard, card));
    expect(markup.includes("data-card-menu")).toBe(actions.secondaryActions.length > 0);
  });
});
