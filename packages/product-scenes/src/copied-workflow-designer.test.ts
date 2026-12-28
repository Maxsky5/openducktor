import { describe, expect, test } from "bun:test";
import { DESIGNER_TEXT } from "./replicas/workflows/designer-text";
import type { CanvasFrame, LineRoute } from "./replicas/workflows/model";
import { routeText } from "./replicas/workflows/text";
import { fitViewport, fromLeft } from "./replicas/workflows/viewport";
import {
  BUTTONS,
  CANVAS_SIZE,
  EDITS,
  FRAMES,
  ISSUE_TYPES,
  LINES,
  NEW_ROUTE,
  OLD_ROUTE,
  OUTLINE_TRANSITIONS,
  READ_CALL,
  ROLES,
  STARTUP_STEPS,
  STATE_LIST,
  STEPS,
  TEST_CALL,
  WORKFLOW,
} from "./scenes/workflow-designer/sample";
import { importProduct, readProductWords } from "./test-support/product-source";
import {
  HOST_ROLES,
  published,
  routed,
  staffed,
  stated,
  type Summary,
} from "./test-support/workflow-designer-product";
import {
  canvasOf,
  EDITOR,
  eventOf,
  layout,
  names,
  viewports,
  type WorkflowDocument,
} from "./test-support/workflow-editor-product";

/** A completed call of a designer tool, as the transcript holds it. */
type ToolMeta = {
  kind: "tool";
  tool: string;
  toolType: "workflow";
  status: "completed";
  input: Record<string, string>;
  output: string;
};

// SAFETY: designer-tool-call.ts exports these functions, and a missing export fails the test.
const cards = await importProduct<{
  designerToolTitle: (tool: string) => string;
  designerToolIconKind: (tool: string) => string;
  readDesignerToolSummary: (tool: string, meta: ToolMeta) => string;
}>("packages/frontend-core/src/sessions/messages/designer-tool-call.ts");

/** The frame of the canvas that the editor gives `document` in auto layout. */
function frameOf(document: WorkflowDocument): CanvasFrame {
  const positions = layout.autoLayout(document.definition);
  const { routes, content } = canvasOf(document, positions, HOST_ROLES);
  if (!content) throw new Error("The canvas has no content.");
  return {
    positions,
    routes: Object.fromEntries(
      [...routes].map(([id, { path, labelBox }]): [string, LineRoute] => [
        id,
        { path, label: labelBox },
      ]),
    ),
    content,
  };
}

const problemsOf = (document: WorkflowDocument): string[] =>
  canvasOf(document, layout.autoLayout(document.definition), HOST_ROLES).view.problems.map(
    ({ severity }) => severity,
  );

describe("the workflow designer copied from the app", () => {
  test("each frame of the canvas is the auto layout of the draft after the call", () => {
    expect<CanvasFrame>(frameOf(published)).toEqual(FRAMES.published);
    expect<CanvasFrame>(frameOf(stated.document)).toEqual(FRAMES.added);
    expect<CanvasFrame>(frameOf(routed.document)).toEqual(FRAMES.routed);
    // The step changes no box and no line.
    expect<CanvasFrame>(frameOf(staffed.document)).toEqual(FRAMES.added);
  });

  test("the element list has the elements of the draft", () => {
    const { definition } = routed.document;
    expect(definition.states.map(({ id, label, tone }) => ({ id, label, tone }))).toEqual(
      STATE_LIST.map((state) => ({ ...state })),
    );
    const rowNames = names.eventRowNames(definition);
    expect(
      definition.events.map((event) => ({
        id: event.id,
        name: rowNames.get(event.id),
        route: names.eventRouteLabel(definition, event),
        triggered: true,
      })),
    ).toEqual(OUTLINE_TRANSITIONS.map((row) => ({ ...row })));
    expect(names.eventRouteLabel(published.definition, eventOf(published, "builder_done"))).toBe(
      OLD_ROUTE,
    );
    const labels = new Map(HOST_ROLES.map(({ id, label }) => [id, label]));
    expect(definition.roles.map(({ id }) => ({ id, name: labels.get(id) }))).toEqual(
      ROLES.map((role) => ({ ...role })),
    );
    expect(definition.steps.map(({ id, label }) => ({ id, name: label }))).toEqual(
      STEPS.map((step) => ({ ...step })),
    );
    expect(definition.actions).toHaveLength(BUTTONS);
    expect(definition.issueTypes).toHaveLength(ISSUE_TYPES);
    expect(
      canvasOf(routed.document, layout.autoLayout(definition), HOST_ROLES).texts.toSorted(),
    ).toEqual(LINES.map(({ text }): string => text).toSorted());
  });

  test("the draft has one warning until the transitions reach the new state", () => {
    expect(problemsOf(published)).toEqual([]);
    expect(problemsOf(stated.document)).toEqual(["warning"]);
    expect(problemsOf(staffed.document)).toEqual(["warning"]);
    expect(problemsOf(routed.document)).toEqual([]);
  });

  test("each card has the title, the icon, and the summary of its call", () => {
    const warning = {
      severity: "warning",
      path: ["states", 2],
      message: "Tasks cannot reach the state.",
    };
    const call = (tool: string, summary: Summary, problems: readonly (typeof warning)[]) => ({
      title: cards.designerToolTitle(tool),
      icon: cards.designerToolIconKind(tool),
      line: cards.readDesignerToolSummary(tool, {
        kind: "tool",
        tool: `mcp__openducktor_workflows__${tool}`,
        toolType: "workflow",
        status: "completed",
        input: { workflowId: WORKFLOW.id },
        output: JSON.stringify({ ...summary, workflowId: WORKFLOW.id, problems }),
      }),
    });
    const calls = {
      states: call("odt_edit_workflow_states", stated.summary, [warning]),
      steps: call("odt_edit_workflow_steps", staffed.summary, [warning]),
      transitions: call("odt_edit_workflow_transitions", routed.summary, []),
    };
    for (const key of ["states", "steps", "transitions"] as const) {
      const { title, icon, result } = EDITS[key];
      expect(calls[key]).toEqual({ title, icon, line: `${WORKFLOW.id} · ${result}` });
    }
    expect(cards.designerToolTitle("odt_create_role")).toBe(EDITS.role.title);
    expect(cards.designerToolIconKind("odt_create_role")).toBe(EDITS.role.icon);
    expect<string>(EDITS.role.result).toBe(ROLES[1].name);
    expect(cards.designerToolTitle("odt_read_workflow")).toBe(READ_CALL.name);
    expect(cards.designerToolTitle("odt_simulate_workflow_task")).toBe(TEST_CALL.name);
  });

  test("the canvas shows the whole new workflow from the start", () => {
    for (const size of [CANVAS_SIZE.wide, CANVAS_SIZE.tablet]) {
      const { content } = FRAMES.routed;
      expect(fromLeft(fitViewport(content, size), size)).toEqual(
        viewports.readableViewport(content, size),
      );
    }
  });

  test("the words of the chat, the panel, and the startup steps", async () => {
    const words = await readProductWords([
      `${EDITOR}/chat/workflow-designer-chat.tsx`,
      `${EDITOR}/chat/workflow-editor-layout.tsx`,
      "packages/host/src/application/workspaces/workspace-session-target.ts",
      "packages/host/src/application/workspaces/workspace-session-launch-service.ts",
    ]);
    const copied = [...Object.values(DESIGNER_TEXT), ...STARTUP_STEPS.map(({ label }) => label)];
    expect(copied.filter((text) => !words.includes(text))).toEqual([]);
  });

  test("a route breaks only between the names of its states", () => {
    expect(routeText(NEW_ROUTE)).toBe("In\u00a0progress →\u00a0Security\u00a0review");
  });
});
