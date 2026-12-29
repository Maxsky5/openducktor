import {
  agentPromptPlaceholderValues,
  ODT_BROWSER_TOOL_NAMES,
  ODT_SUBAGENT_TOOL_NAMES,
} from "@openducktor/contracts";
import { describe, expect, test } from "bun:test";
import {
  EMPTY_PROMPT_SETTINGS,
  isPromptOverrideOutdated,
  type PromptSettings,
} from "../../task-workflow/prompt-layers";
import {
  BASE_PROMPT_PLACEHOLDERS,
  GIT_PLACEHOLDERS,
  HUMAN_FEEDBACK_PLACEHOLDERS,
} from "../../task-workflow/task-prompts";
import { PULL_REQUEST_LAUNCH } from "../../task-workflow/pull-request-launch";
import { NAMING_PROMPT_PLACEHOLDERS } from "../../naming/naming-prompts";
import { specPlanBuildWorkflow } from "./workflow";
import { specPlanBuildPromptKey, rolePromptKey } from "../../../test-support/spec-plan-build";

/** The layer problems of the prompts that a Spec session builds. */
const findLayerProblem = (
  settings: Parameters<typeof specPlanBuildWorkflow.prompts.findLayerProblem>[0],
) => specPlanBuildWorkflow.prompts.findLayerProblem(settings, { role: "spec" });

const withOverrides = (overrides: PromptSettings["global"]["overrides"]): PromptSettings => ({
  global: { overrides, appends: {} },
});

const taskContext = {
  taskId: "task-42",
  title: "Improve orchestration",
  issueType: "feature" as const,
  status: "spec_ready",
  description: "Rebuild agent workflows",
  specMarkdown: "Saved spec body",
  planMarkdown: "Saved plan body",
  latestQaReportMarkdown: "Saved QA body",
};

const systemPromptForRole = (role: string): string =>
  specPlanBuildWorkflow.prompts.systemPrompt({
    role,
    task: taskContext,
    settings: EMPTY_PROMPT_SETTINGS,
  }).prompt;

const expectPromptToContainAll = (prompt: string, fragments: string[]) => {
  for (const fragment of fragments) {
    expect(prompt).toContain(fragment);
  }
};

describe("buildAgentSystemPrompt", () => {
  test("names the available delegation tools without repeating their schemas", () => {
    const prompt = systemPromptForRole("build");
    for (const tool of ODT_SUBAGENT_TOOL_NAMES) {
      expect(prompt).toContain(tool);
      expect(prompt).not.toContain(`${tool}({`);
    }
    const legacy = specPlanBuildWorkflow.prompts.systemPrompt({
      role: "build",
      task: taskContext,
      supportsSubagents: false,
      settings: EMPTY_PROMPT_SETTINGS,
    });
    expect(legacy.prompt).not.toContain("odt_start_subagent");
  });

  test.each([
    ["spec", "spec"],
    ["planner", "plan"],
    ["build", "spec, plan"],
    ["qa", "qaReport"],
  ] as const)("shows %s workflow code access beside the shared artifact setter", (role, codes) => {
    const prompt = systemPromptForRole(role);

    expect(prompt).toContain("- odt_set_task_artifact(");
    expect(prompt).toContain(
      `Allowed workflow codes for odt_set_task_artifact: ${codes}. Free-artifact writes are also allowed.`,
    );
  });

  test("keeps the task restrictions and omits saved artifact bodies from the role prompt", () => {
    const prompt = systemPromptForRole("planner");

    expectPromptToContainAll(prompt, [
      'odt_read_task_assets({"taskId": string, "assetIds": string[]})',
      "This session's task ID is task-42. Always pass exact task IDs, never derived from titles or slugs.",
      "Artifact changes and workflow events apply only to task-42; you may read or update any other task in this workspace.",
      "Start each session by calling odt_read_task with taskId task-42 to load task fields, workflow artifact states, and metadata for all current workflow and free artifacts.",
      "description: Rebuild agent workflows",
      'After odt_read_task, read needed content with odt_read_task_artifacts, for example odt_read_task_artifacts({"taskId":"task-42","codes":["spec"]}).',
    ]);
    expect(prompt).not.toContain(taskContext.specMarkdown);
    expect(prompt).not.toContain(taskContext.planMarkdown);
    expect(prompt).not.toContain(taskContext.latestQaReportMarkdown);
    // The MCP definitions describe browser tool input, so the prompt names the tools only.
    expect(prompt).toContain(`- Browser tools: ${ODT_BROWSER_TOOL_NAMES.join(", ")}`);
    expect(prompt).not.toContain("odt_browser_click({");
    expect(prompt).not.toContain("- odt_apply_workflow_event(");
    expect(prompt).not.toContain("Workflow events for odt_apply_workflow_event");
  });

  test("lists the tools and the workflow events of Builder", () => {
    const prompt = systemPromptForRole("build");

    expect(prompt).toContain("- odt_set_task_artifact(");
    expect(prompt).toContain("Allowed workflow codes for odt_set_task_artifact: spec, plan.");
    expect(prompt).toContain(
      [
        '- odt_apply_workflow_event({"taskId": string, "eventId": string, "note"?: string})',
        "- odt_set_pull_request(",
      ].join("\n"),
    );
    expect(prompt).toContain(
      [
        "- Workflow events for odt_apply_workflow_event:",
        "  - build-blocked (note required): Move the task to blocked. Put the reason in the note.",
        "  - build-resumed: Move a blocked task back to in_progress.",
        "  - build-completed: Move an in_progress task to ai_review, or to human_review when the latest QA report is approved.",
      ].join("\n"),
    );
  });

  test("only Builder gets the event tool, and every other role works in read-only mode", () => {
    for (const role of ["spec", "planner", "build", "qa"]) {
      const prompt = systemPromptForRole(role);
      expect(prompt.includes("read-only mode")).toBe(role !== "build");
      expect(prompt.includes("- odt_apply_workflow_event(")).toBe(role === "build");
    }
  });

  const READ_ONLY =
    "You operate in read-only mode for repository mutation. Never modify files, git state, or environment.";
  const LISTED_TOOLS_ONLY =
    "Never invent ODT tool names or call ODT workflow tools outside the allowed list.";
  const REPORT_FAILED_SAVE = "If saving fails, report the failure instead of claiming completion.";
  test.each([
    [
      "spec",
      [
        READ_ONLY,
        LISTED_TOOLS_ONLY,
        REPORT_FAILED_SAVE,
        "The user owns product decisions.",
        "ask a concise question in chat and wait for the answer",
      ],
    ],
    [
      "planner",
      [
        READ_ONLY,
        LISTED_TOOLS_ONLY,
        REPORT_FAILED_SAVE,
        "Ask the user when a choice would change required product behavior, scope, or a fixed constraint.",
      ],
    ],
    [
      "build",
      [
        LISTED_TOOLS_ONLY,
        "Get user approval before changing required scope, design contracts, or security posture",
        "ask the user to choose whether to expand this task, create a separate task, or decline it",
        "create a meaningful Conventional Commit before you send build-completed",
      ],
    ],
    ["qa", [READ_ONLY, LISTED_TOOLS_ONLY]],
  ])("the system prompt of %s keeps the rules that protect the user", (role, rules) => {
    expectPromptToContainAll(systemPromptForRole(role), rules);
  });

  test("override template always wins even with stale baseVersion", () => {
    const result = specPlanBuildWorkflow.prompts.systemPrompt({
      role: "spec",
      task: taskContext,
      settings: withOverrides({
        [rolePromptKey("spec")]: {
          template: "Custom spec prompt for {{task.id}}",
          baseVersion: 999,
        },
      }),
    });

    expect(result.prompt).toContain("Custom spec prompt for task-42");
  });

  test("throws actionable error for unsupported override placeholders", () => {
    expect(
      () =>
        specPlanBuildWorkflow.prompts.systemPrompt({
          role: "spec",
          task: taskContext,
          settings: withOverrides({
            [rolePromptKey("spec")]: {
              template: "Custom {{unknown.placeholder}}",
              baseVersion: 1,
            },
          }),
        }).prompt,
    ).toThrow(
      'The global override of prompt "spec.instructions" has a placeholder problem. Unsupported placeholder: {{unknown.placeholder}}. This prompt can fill: {{role}}, {{role.allowedTools}}, {{task.id}}, {{task.title}}, {{task.issueType}}, {{task.status}}, {{task.description}}. Edit or turn off this override in Settings.',
    );
  });

  test("allows enabled empty override templates without runtime failure", () => {
    const result = specPlanBuildWorkflow.prompts.systemPrompt({
      role: "spec",
      task: taskContext,
      settings: withOverrides({
        [specPlanBuildPromptKey("workflow.rules")]: {
          template: "",
          baseVersion: 3,
          enabled: true,
        },
      }),
    });

    expect(result.prompt).not.toContain("Workflow constraints you must obey:");
  });
});

describe("kickoff and permission prompts", () => {
  test("build kickoff requests implementation without naming a worktree", () => {
    const prompt = specPlanBuildWorkflow.prompts.kickoffPrompt({
      role: "build",
      launchActionId: "build_implementation_start",
      task: { taskId: "task-1" },
      settings: EMPTY_PROMPT_SETTINGS,
    }).prompt;

    expectPromptToContainAll(prompt, [
      "Implement this task",
      "submit the completed change with odt_apply_workflow_event with eventId build-completed",
      "taskId task-1",
    ]);
    expect(prompt).not.toContain("worktree");
    expect(prompt).not.toContain("Choose implementation details");
  });

  test("rejects a kickoff of a launch that sends a message", () => {
    expect(() =>
      specPlanBuildWorkflow.prompts.kickoffPrompt({
        role: "build",
        launchActionId: "build_rebase_conflict_resolution",
        task: { taskId: "task-1" },
        settings: EMPTY_PROMPT_SETTINGS,
      }),
    ).toThrow('Launch action "build_rebase_conflict_resolution" sends a message prompt.');
  });

  test("QA rework kickoff directs finding triage and resubmission", () => {
    const prompt = specPlanBuildWorkflow.prompts.kickoffPrompt({
      role: "build",
      launchActionId: "build_after_qa_rejected",
      task: { taskId: "task-1" },
      settings: EMPTY_PROMPT_SETTINGS,
    }).prompt;

    expectPromptToContainAll(prompt, [
      "latest QA rejection",
      "Check each finding against the current code",
      "Fix valid in-scope issues and explain why you decline any other finding",
      "Submit the completed change with odt_apply_workflow_event with eventId build-completed",
      "Use taskId task-1 for every task-bound odt_* tool call",
    ]);
  });

  test("human-review kickoff embeds the requested feedback into the kickoff instructions", () => {
    const prompt = specPlanBuildWorkflow.prompts.kickoffPrompt({
      role: "build",
      launchActionId: "build_after_human_request_changes",
      task: {
        taskId: "task-1",
      },
      humanFeedback: "Update the task summary and rerun the desktop tests.",
      settings: EMPTY_PROMPT_SETTINGS,
    }).prompt;

    expectPromptToContainAll(prompt, [
      "Address the requested changes for this task.",
      "Requested changes from human review:",
      "Update the task summary and rerun the desktop tests.",
      "Submit the completed change with odt_apply_workflow_event with eventId build-completed.",
      "Use taskId task-1 for every task-bound odt_* tool call.",
    ]);
  });

  test.each([
    ["spec", "spec_initial", "specification", "spec"],
    ["planner", "planner_initial", "implementation plan", "plan"],
  ] as const)(
    "%s kickoff requests the artifact and leaves policy to the system prompt",
    (role, launchActionId, artifact, code) => {
      const prompt = specPlanBuildWorkflow.prompts.kickoffPrompt({
        role,
        launchActionId,
        task: { taskId: "task-1" },
        settings: EMPTY_PROMPT_SETTINGS,
      }).prompt;

      expectPromptToContainAll(prompt, [
        `Write the ${artifact}`,
        `save it with odt_set_task_artifact and code ${code}`,
        "taskId task-1",
      ]);
      expect(prompt).not.toMatch(
        /permission|confirmation|conflicts|question tool|artifact format/i,
      );
      expect(prompt).not.toContain("{{task.id}}");
    },
  );

  test("qa kickoff requests a review and verdict", () => {
    const qaPrompt = specPlanBuildWorkflow.prompts.kickoffPrompt({
      role: "qa",
      launchActionId: "qa_review",
      task: {
        taskId: "task-1",
      },
      settings: EMPTY_PROMPT_SETTINGS,
    }).prompt;

    expectPromptToContainAll(qaPrompt, [
      "Review this task's implementation",
      "submit one QA report with exactly one odt_set_task_artifact call using code qaReport and verdict approved or rejected",
      "taskId task-1",
    ]);
  });

  test("rejects human-review kickoff overrides that omit the feedback placeholder", () => {
    expect(
      () =>
        specPlanBuildWorkflow.prompts.kickoffPrompt({
          role: "build",
          launchActionId: "build_after_human_request_changes",
          task: {
            taskId: "task-2",
          },
          humanFeedback: "Tighten the validation copy.",
          settings: withOverrides({
            [specPlanBuildPromptKey("messages.build_requested_changes")]: {
              template: "Review {{task.id}} before editing.",
              baseVersion: 3,
              enabled: true,
            },
          }),
        }).prompt,
    ).toThrow(
      'The global override of prompt "messages.build_requested_changes" has a placeholder problem. Missing required placeholder: {{humanFeedback}}. This prompt can fill: {{role}}, {{role.allowedTools}}, {{task.id}}, {{task.title}}, {{task.issueType}}, {{task.status}}, {{task.description}}, {{humanFeedback}}. Edit or turn off this override in Settings.',
    );
  });

  test("rejects empty human-feedback placeholder values", () => {
    expect(
      () =>
        specPlanBuildWorkflow.prompts.kickoffPrompt({
          role: "build",
          launchActionId: "build_after_human_request_changes",
          task: {
            taskId: "task-3",
          },
          humanFeedback: "   ",
          settings: EMPTY_PROMPT_SETTINGS,
        }).prompt,
    ).toThrow('Prompt placeholder "humanFeedback" must not be empty.');
  });

  test("pull request kickoff names the base branch without its remote, and the task, and keeps the edits of other authors", () => {
    const result = specPlanBuildWorkflow.prompts.kickoffPrompt({
      role: "build",
      launchActionId: "pull_request",
      task: {
        taskId: "task-1",
      },
      targetBranch: {
        remote: "origin",
        branch: "release/2026.04",
      },
      settings: EMPTY_PROMPT_SETTINGS,
    });
    const prompt = result.prompt;

    expectPromptToContainAll(prompt, [
      "Pull request base:\nrelease/2026.04",
      "After the pull request exists, call odt_set_pull_request with taskId task-1 and the pull request number.",
      "Preserve useful context, links, media, and edits from other authors.",
    ]);
    expect(prompt).not.toContain("origin/release/2026.04");
  });

  test("rejects pull request generation kickoff when target branch context is missing", () => {
    expect(
      () =>
        specPlanBuildWorkflow.prompts.kickoffPrompt({
          role: "build",
          launchActionId: "pull_request",
          task: {
            taskId: "task-1",
          },
          settings: EMPTY_PROMPT_SETTINGS,
        }).prompt,
    ).toThrow('Missing required git context for "messages.pull_request": targetBranch.');
  });

  test("rejects an upstream-relative pull request target", () => {
    expect(
      () =>
        specPlanBuildWorkflow.prompts.kickoffPrompt({
          role: "build",
          launchActionId: "pull_request",
          task: {
            taskId: "task-1",
          },
          targetBranch: { branch: "@{upstream}" },
          settings: EMPTY_PROMPT_SETTINGS,
        }).prompt,
    ).toThrow(
      "Pull request generation requires an explicit target branch; '@{upstream}' cannot identify a pull request base branch.",
    );
  });

  test("ignores disabled overrides when building prompts", () => {
    const prompt = specPlanBuildWorkflow.prompts.kickoffPrompt({
      role: "planner",
      launchActionId: "planner_initial",
      task: {
        taskId: "task-2",
      },
      settings: withOverrides({
        [specPlanBuildPromptKey("messages.plan_start")]: {
          template: "Disabled custom kickoff",
          baseVersion: 2,
          enabled: false,
        },
      }),
    }).prompt;

    expect(prompt).toBe(
      specPlanBuildWorkflow.prompts.kickoffPrompt({
        role: "planner",
        launchActionId: "planner_initial",
        task: { taskId: "task-2" },
        settings: EMPTY_PROMPT_SETTINGS,
      }).prompt,
    );
    expect(prompt).not.toContain("Disabled custom kickoff");
  });

  test("builds read-only permission rejection message", () => {
    expect(
      specPlanBuildWorkflow.prompts.readOnlyRejection({
        role: "qa",
        settings: EMPTY_PROMPT_SETTINGS,
      }),
    ).toBe(
      "Rejected by OpenDucktor qa read-only policy: this role cannot use mutating tools in this session.",
    );
  });

  test("the built-in conflict message keeps Git context and omits raw output of any length", () => {
    const message = (conflictOutput: string) =>
      specPlanBuildWorkflow.prompts.messagePrompt({
        role: "build",
        launchActionId: "build_rebase_conflict_resolution",
        task: { taskId: "task-1" },
        git: {
          operationLabel: "direct merge (rebase)",
          currentBranch: "feature/task-1",
          targetBranch: "origin/main",
          conflictedFiles: ["src/main.ts", "src/lib.ts"],
          conflictOutput,
        },
        settings: EMPTY_PROMPT_SETTINGS,
      }).prompt;

    const prompt = message("CONFLICT (content): Merge conflict in src/main.ts");
    expect(message("x".repeat(10_000))).toBe(prompt);
    expectPromptToContainAll(prompt, [
      "Resolve the conflicts below and finish the interrupted git operation.",
      "Git context:",
      "- Operation: direct merge (rebase)",
      "- Current branch: feature/task-1",
      "- Target branch: origin/main",
      "- Conflicted files:",
      "- src/main.ts",
      "- src/lib.ts",
      "Use taskId task-1 for any task-bound odt_* tool calls.",
      "preserve compatible changes, and avoid unrelated edits",
      "Do not abort the git operation unless explicitly asked.",
    ]);
    expect(prompt).not.toContain("CONFLICT (content)");
  });

  test("keeps git placeholders available to a stale enabled override", () => {
    const result = specPlanBuildWorkflow.prompts.messagePrompt({
      role: "build",
      launchActionId: "build_rebase_conflict_resolution",
      task: {
        taskId: "OVERRIDE_TASK_SENTINEL",
      },
      git: {
        operationLabel: "OVERRIDE_OPERATION_SENTINEL",
        currentBranch: "OVERRIDE_CURRENT_BRANCH_SENTINEL",
        targetBranch: "OVERRIDE_TARGET_BRANCH_SENTINEL",
        conflictedFiles: ["OVERRIDE_FILE_SENTINEL.ts"],
        conflictOutput: "OVERRIDE_OUTPUT_SENTINEL",
      },
      settings: withOverrides({
        [specPlanBuildPromptKey("messages.build_git_conflict")]: {
          template:
            "{{git.operationLabel}}\n{{git.currentBranch}}\n{{git.targetBranch}}\n{{git.conflictedFiles}}\n{{git.conflictOutput}}\n{{task.id}}",
          baseVersion: 2,
          enabled: true,
        },
      }),
    });

    expectPromptToContainAll(result.prompt, [
      "OVERRIDE_OPERATION_SENTINEL",
      "OVERRIDE_CURRENT_BRANCH_SENTINEL",
      "OVERRIDE_TARGET_BRANCH_SENTINEL",
      "OVERRIDE_FILE_SENTINEL.ts",
      "OVERRIDE_OUTPUT_SENTINEL",
      "OVERRIDE_TASK_SENTINEL",
    ]);
  });

  test("rejects git conflict resolution message when required git context is missing", () => {
    expect(
      () =>
        specPlanBuildWorkflow.prompts.messagePrompt({
          role: "build",
          launchActionId: "build_rebase_conflict_resolution",
          task: {
            taskId: "task-1",
          },
          git: {
            targetBranch: "origin/main",
            conflictedFiles: ["src/main.ts"],
          },
          settings: EMPTY_PROMPT_SETTINGS,
        }).prompt,
    ).toThrow(
      'Missing required git conflict context for "messages.build_git_conflict": operationLabel.',
    );
  });

  test("rejects git placeholders when the selected template does not receive git context", () => {
    expect(
      () =>
        specPlanBuildWorkflow.prompts.kickoffPrompt({
          role: "planner",
          launchActionId: "planner_initial",
          task: {
            taskId: "task-2",
          },
          settings: withOverrides({
            [specPlanBuildPromptKey("messages.plan_start")]: {
              template: "Planner kickoff {{git.conflictOutput}}",
              baseVersion: 2,
              enabled: true,
            },
          }),
        }).prompt,
    ).toThrow(
      'The global override of prompt "messages.plan_start" has a placeholder problem. This prompt cannot fill {{git.conflictOutput}}.',
    );
  });
});

describe("prompt layers", () => {
  const specStart = specPlanBuildPromptKey("messages.spec_start");
  const kickoff = (settings: PromptSettings) =>
    specPlanBuildWorkflow.prompts.kickoffPrompt({
      role: "spec",
      launchActionId: "spec_initial",
      task: { taskId: "task-7" },
      settings,
    }).prompt;

  test.each([
    [rolePromptKey("spec"), "spec", null],
    [rolePromptKey("planner"), "planner", null],
    [rolePromptKey("build"), "build", null],
    [rolePromptKey("qa"), "qa", null],
    [specPlanBuildPromptKey("workflow.rules"), "build", null],
    [specPlanBuildPromptKey("workflow.tool_rules"), "build", null],
    [specPlanBuildPromptKey("workflow.task_context"), "build", null],
    [specStart, "spec", "spec_initial"],
    [specPlanBuildPromptKey("messages.plan_start"), "planner", "planner_initial"],
    [specPlanBuildPromptKey("messages.build_start"), "build", "build_implementation_start"],
    [
      specPlanBuildPromptKey("messages.build_after_qa_rejection"),
      "build",
      "build_after_qa_rejected",
    ],
    [
      specPlanBuildPromptKey("messages.build_requested_changes"),
      "build",
      "build_after_human_request_changes",
    ],
    [specPlanBuildPromptKey("messages.pull_request"), "build", "pull_request"],
    [specPlanBuildPromptKey("messages.qa_review"), "qa", "qa_review"],
    [
      specPlanBuildPromptKey("messages.build_git_conflict"),
      "build",
      "build_rebase_conflict_resolution",
    ],
    [specPlanBuildPromptKey("workflow.read_only_rejection"), "qa", null],
    [specPlanBuildPromptKey("workflow.goal"), "build", "build_implementation_start"],
  ] as const)(
    "uses the older saved override of %s and reports it as outdated",
    (key, role, launchActionId) => {
      const { prompts } = specPlanBuildWorkflow;
      const current = prompts.templates.find((entry) => entry.key === key)!;
      const required = (current.requiredPlaceholders ?? []).map((name) => `{{${name}}}`);
      const override = {
        template: ["Custom {{role}}", ...required].join(" "),
        baseVersion: current.builtinVersion - 1,
        enabled: true,
      };
      expect(isPromptOverrideOutdated(override, current.builtinVersion)).toBe(true);

      const input = { role, task: taskContext, settings: withOverrides({ [key]: override }) };
      const launch = { ...input, launchActionId: launchActionId! };
      const render = {
        system: () => prompts.systemPrompt(input).prompt,
        permission: () => prompts.readOnlyRejection(input),
        goal: () => prompts.goalPrompt(launch).prompt,
        message: () => prompts.messagePrompt(launch).prompt,
        kickoff: () =>
          prompts.kickoffPrompt({
            ...launch,
            humanFeedback: "Fix it.",
            targetBranch: { branch: "main" },
          }).prompt,
      };
      expect(render[current.purpose]()).toContain(`Custom ${role}`);
    },
  );

  test("an enabled empty override sends no kickoff text", () => {
    expect(
      kickoff(withOverrides({ [specStart]: { template: "", baseVersion: 1, enabled: true } })),
    ).toBe("");
  });

  test("uses the repository override over the global override", () => {
    expect(
      kickoff({
        global: {
          overrides: { [specStart]: { template: "global", baseVersion: 1, enabled: true } },
          appends: {},
        },
        repository: {
          overrides: { [specStart]: { template: "repo", baseVersion: 1, enabled: true } },
          appends: {},
        },
      }),
    ).toBe("repo");
  });

  test("uses the global override when the repository override is off", () => {
    expect(
      kickoff({
        global: {
          overrides: { [specStart]: { template: "global", baseVersion: 1, enabled: true } },
          appends: {},
        },
        repository: {
          overrides: { [specStart]: { template: "repo", baseVersion: 1, enabled: false } },
          appends: {},
        },
      }),
    ).toBe("global");
  });

  test("adds the global then the repository append after any base", () => {
    expect(
      kickoff({
        global: {
          overrides: {},
          appends: { [specStart]: { text: "Global {{task.id}}", enabled: true } },
        },
        repository: {
          overrides: { [specStart]: { template: "Repo base", baseVersion: 1, enabled: true } },
          appends: { [specStart]: { text: "  Repo extra  ", enabled: true } },
        },
      }),
    ).toBe("Repo base\n\nGlobal task-7\n\nRepo extra");
  });

  test("ignores an append that is off or blank", () => {
    const builtin = kickoff(EMPTY_PROMPT_SETTINGS);
    expect(
      kickoff({
        global: { overrides: {}, appends: { [specStart]: { text: "Off", enabled: false } } },
        repository: { overrides: {}, appends: { [specStart]: { text: "  ", enabled: true } } },
      }),
    ).toBe(builtin);
  });

  test("puts the role append after the role instructions and before the workflow rules", () => {
    const prompt = specPlanBuildWorkflow.prompts.systemPrompt({
      role: "spec",
      task: taskContext,
      settings: {
        global: {
          overrides: {},
          appends: { [rolePromptKey("spec")]: { text: "ROLE_APPEND_SENTINEL", enabled: true } },
        },
      },
    }).prompt;
    const builtin = systemPromptForRole("spec");
    const rulesStart = builtin.indexOf("Workflow constraints you must obey:");

    expect(prompt).toBe(
      `${builtin.slice(0, rulesStart).trimEnd()}\n\nROLE_APPEND_SENTINEL\n\n${builtin.slice(rulesStart)}`,
    );
  });

  test("rejects an append placeholder that the prompt cannot fill", () => {
    expect(() =>
      kickoff({
        global: { overrides: {}, appends: {} },
        repository: {
          overrides: {},
          appends: { [specStart]: { text: "On {{git.currentBranch}}", enabled: true } },
        },
      }),
    ).toThrow(
      'The repository append of prompt "messages.spec_start" has a placeholder problem. This prompt cannot fill {{git.currentBranch}}. This prompt can fill: {{role}}, {{role.allowedTools}}, {{task.id}}, {{task.title}}, {{task.issueType}}, {{task.status}}, {{task.description}}. Edit or turn off this append in Settings.',
    );
  });
});

describe("prompts.placeholdersOf", () => {
  const base = [
    "role",
    "role.allowedTools",
    "task.id",
    "task.title",
    "task.issueType",
    "task.status",
    "task.description",
  ];
  const git = [
    "git.operationLabel",
    "git.currentBranch",
    "git.targetBranch",
    "git.conflictedFiles",
    "git.conflictOutput",
  ];
  const { placeholdersOf } = specPlanBuildWorkflow.prompts;

  test.each([
    [rolePromptKey("build"), base],
    [specPlanBuildPromptKey("workflow.rules"), base],
    [specPlanBuildPromptKey("workflow.read_only_rejection"), base],
    [specPlanBuildPromptKey("messages.spec_start"), base],
    [specPlanBuildPromptKey("messages.build_requested_changes"), [...base, "humanFeedback"]],
    [specPlanBuildPromptKey("messages.build_git_conflict"), [...base, ...git]],
    [specPlanBuildPromptKey("messages.pull_request"), [...base, ...git]],
  ])("lists the placeholders that %s can fill", (key, expected) => {
    expect(placeholdersOf(key)).toEqual(expected);
  });
});

describe("prompts.findLayerProblem", () => {
  const taskContextKey = specPlanBuildPromptKey("workflow.task_context");

  test("names the prompt, scope, and layer of a saved layer that is on", () => {
    const template = "QA required: {{task.qaRequired}}";
    expect(
      findLayerProblem(withOverrides({ [taskContextKey]: { template, baseVersion: 1 } })),
    ).toBe(
      'The global override of prompt "workflow.task_context" has a placeholder problem. Unsupported placeholder: {{task.qaRequired}}. This prompt can fill: {{role}}, {{role.allowedTools}}, {{task.id}}, {{task.title}}, {{task.issueType}}, {{task.status}}, {{task.description}}. Edit or turn off this override in Settings.',
    );
    expect(
      findLayerProblem(
        withOverrides({ [taskContextKey]: { template, baseVersion: 1, enabled: false } }),
      ),
    ).toBeUndefined();
    expect(findLayerProblem(EMPTY_PROMPT_SETTINGS)).toBeUndefined();
  });

  test("does not check an override that a repository override hides", () => {
    expect(
      findLayerProblem({
        global: {
          overrides: {
            [taskContextKey]: { template: "{{git.targetBranch}}", baseVersion: 1, enabled: true },
          },
          appends: {},
        },
        repository: {
          overrides: { [taskContextKey]: { template: "Repo", baseVersion: 1, enabled: true } },
          appends: { [taskContextKey]: { text: "Off {{nope}}", enabled: false } },
        },
      }),
    ).toBeUndefined();
  });

  test("checks only the prompts that the session builds", () => {
    const goalKey = specPlanBuildPromptKey("workflow.goal");
    const qaKickoffKey = specPlanBuildPromptKey("messages.qa_review");
    const settings = withOverrides({
      [goalKey]: { template: "Goal for {{humanFeedback}}", baseVersion: 1 },
      [qaKickoffKey]: { template: "Review {{git.targetBranch}}", baseVersion: 1 },
    });
    // A bad goal or kickoff override does not block a session that does not build it.
    expect(findLayerProblem(settings)).toBeUndefined();
    expect(
      specPlanBuildWorkflow.prompts.findLayerProblem(settings, {
        role: "qa",
        launchActionId: "qa_review",
      }),
    ).toContain('The global override of prompt "messages.qa_review" has a placeholder problem.');
  });

  test("names the repository append", () => {
    expect(
      findLayerProblem({
        global: { overrides: {}, appends: {} },
        repository: {
          overrides: {},
          appends: { [taskContextKey]: { text: "{{humanFeedback}}", enabled: true } },
        },
      }),
    ).toContain("The repository append of prompt");
  });
});

describe("placeholder groups", () => {
  test("hold each supported placeholder exactly once", () => {
    expect(
      [
        ...BASE_PROMPT_PLACEHOLDERS,
        ...HUMAN_FEEDBACK_PLACEHOLDERS,
        ...GIT_PLACEHOLDERS,
        ...NAMING_PROMPT_PLACEHOLDERS,
      ].toSorted(),
    ).toEqual([...agentPromptPlaceholderValues].toSorted());
  });

  // A placeholder that Settings accepts but the launch does not fill would fail a session start.
  test("every launch fills each placeholder that its prompt can fill", () => {
    const { prompts, definition } = specPlanBuildWorkflow;
    const launches = [
      ...definition.steps.flatMap((step) =>
        step.kind === "agent"
          ? step.launchActions.map((launch) => ({ launch, role: step.roleId }))
          : [],
      ),
      { launch: PULL_REQUEST_LAUNCH, role: "build" },
    ];
    expect(launches.length).toBeGreaterThan(1);
    for (const { launch, role } of launches) {
      const key = specPlanBuildPromptKey(launch.template.id);
      const settings: PromptSettings = {
        global: {
          overrides: {},
          appends: {
            [key]: {
              text: prompts
                .placeholdersOf(key)
                .map((placeholder) => `{{${placeholder}}}`)
                .join(" "),
              enabled: true,
            },
          },
        },
      };
      const input = {
        launchActionId: launch.id,
        role,
        task: taskContext,
        humanFeedback: launch.context === "human_feedback" ? "Fix it." : undefined,
        targetBranch: { remote: "origin", branch: "main" },
        settings,
      };
      const build = () =>
        launch.template.kind === "kickoff"
          ? prompts.kickoffPrompt(input)
          : prompts.messagePrompt({ ...input, git: { operationLabel: "rebase" } });
      expect(build, launch.id).not.toThrow();
    }
  });
});
