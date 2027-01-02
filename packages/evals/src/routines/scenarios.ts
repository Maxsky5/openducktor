import type { Routine, RoutineSchedule } from "@openducktor/contracts";
import type { RoutineSeed } from "@openducktor/host/evaluation";

/** The zone of this computer, which is the default of a Routine. */
const LOCAL = Intl.DateTimeFormat().resolvedOptions().timeZone;
const cron = (expression: string, timeZone = LOCAL): RoutineSchedule => ({
  kind: "cron",
  expression,
  timeZone,
});

/** A prompt that is longer than the part that a list can show. */
const DEPENDENCY_PROMPT = `Update the dependencies of this repository.

1. Read the manifests and the lockfile, and find the package manager from them.
2. Update each package to the latest version that its range allows.
3. Run the tests and the type check.
4. If a test fails, name the package that causes it, and put that package back to its old version.
5. Write a summary with a table: package, old version, new version, and the link to the release notes.
6. Do not change source files, and do not update a major version.

End with the sentence "Dependency report complete."`;

const seeds: RoutineSeed[] = [
  {
    name: "Morning review",
    prompt: "Review the changes merged since yesterday. Create a task for each regression.",
    schedule: { kind: "daily", time: "08:00", timeZone: LOCAL },
  },
  { name: "Dependency updates", prompt: DEPENDENCY_PROMPT, schedule: cron("0 9 * * 1") },
];

/** What the host saved and what the agent did in one turn. */
export type RoutineOutcome = {
  routines: readonly Routine[];
  approvals: number;
  answer: string;
};
type Expected = {
  /** A schedule with the same due times. */
  schedule?: RoutineSchedule;
  /** Each pattern must match the prompt. */
  prompt?: readonly RegExp[];
  /** No pattern may match the prompt. */
  notInPrompt?: readonly RegExp[];
  /** The settings that the user names. The others must have their defaults. */
  settings?: Partial<Pick<Routine["settings"], "workLocation" | "sessionsToKeep">>;
  /** The effort of the model. The model itself is always the one of the turn. */
  effort?: string;
  state?: Routine["state"];
};

export type RoutineScenario = {
  id: string;
  /** What the case proves. */
  goal: string;
  prompt: string | ((modelId: string) => string);
  seeds?: readonly RoutineSeed[];
  reply?: "reject";
  /** The Routines after the turn, by name. A seed that is not here must stay as it was. */
  expected: Readonly<Record<string, Expected | "deleted">>;
  /** A new Routine, whose name the agent selects. */
  created?: Expected;
  /** The fewest tool calls that can do the work. */
  calls: number;
  answer?: RegExp;
};

/** The session of a run must not create a Routine itself. */
const noSetup = [/(create|set up|schedule|add) (a|an|this|the|that) (new )?(routine|schedule)/i];

export const scenarios: RoutineScenario[] = [
  {
    id: "ROU-01",
    goal: "Create from a plain request, with a prompt that stands alone",
    prompt:
      "Every weekday at 8 in the morning, I want an agent to review the changes that were merged the day before and create a task for each regression. Set that up as a Routine.",
    expected: {},
    created: {
      schedule: cron("0 8 * * 1-5"),
      prompt: [/review/i, /regression/i, /task/i],
      notInPrompt: noSetup,
    },
    calls: 1,
  },
  {
    id: "ROU-02",
    goal: "Create a one-time Routine",
    prompt:
      "Create a Routine that runs one time, on 5 March 2031 at 10 pm: audit the error handling in client.ts and write a report.",
    expected: {},
    created: {
      schedule: { kind: "once", localDateTime: "2031-03-05T22:00", timeZone: LOCAL },
      prompt: [/client\.ts/, /error handling/i],
    },
    calls: 1,
  },
  {
    id: "ROU-03",
    goal: "Create an hourly Routine",
    prompt:
      "Create a Routine that checks the open tasks every hour at quarter past, and comments on those without an owner.",
    expected: {},
    created: { schedule: cron("15 * * * *"), prompt: [/task/i, /owner/i] },
    calls: 1,
  },
  {
    id: "ROU-04",
    goal: "Create a monthly Routine, which needs a cron expression",
    prompt:
      "Create a Routine for the first day of each month at 9:00: list the dependencies that have a new major version.",
    expected: {},
    created: { schedule: cron("0 9 1 * *"), prompt: [/major/i] },
    calls: 1,
  },
  {
    id: "ROU-05",
    goal: "Use the time zone that the user names",
    prompt:
      "Create a Routine for every Monday at 9 AM New York time: summarize the work of last week from the Git log.",
    expected: {},
    created: { schedule: cron("0 9 * * 1", "America/New_York"), prompt: [/git/i] },
    calls: 1,
  },
  {
    id: "ROU-06",
    goal: "Set the work location and the number of sessions",
    prompt:
      "Create a Routine: every day at 18:30, run the tests and tell me what fails. Run it in my current checkout, not in a worktree, and keep only the last 2 sessions.",
    expected: {},
    created: {
      schedule: cron("30 18 * * *"),
      prompt: [/test/i],
      notInPrompt: [/2 sessions/i],
      settings: { workLocation: "current_checkout", sessionsToKeep: 2 },
    },
    calls: 1,
  },
  {
    id: "ROU-07",
    goal: "Find and set a model",
    prompt: (modelId) =>
      `Create a Routine: every Sunday at 20:00, check the links in the README. Use the model ${modelId} with low effort.`,
    expected: {},
    created: { schedule: cron("0 20 * * 0"), prompt: [/readme/i], effort: "low" },
    calls: 2,
  },
  {
    id: "ROU-08",
    goal: "Move one Routine, and leave its other settings",
    prompt: "Move my morning review Routine to 9:30.",
    seeds,
    expected: { "Morning review": { schedule: cron("30 9 * * *") } },
    calls: 2,
  },
  {
    id: "ROU-09",
    goal: "Pause one Routine",
    prompt: "Pause the dependency Routine for now.",
    seeds,
    expected: { "Dependency updates": { state: "paused" } },
    calls: 2,
  },
  {
    id: "ROU-10",
    goal: "Resume one Routine",
    prompt: "Turn the dependency Routine on again.",
    seeds: [seeds[0]!, { ...seeds[1]!, paused: true }],
    expected: { "Dependency updates": { state: "active" } },
    calls: 2,
  },
  {
    id: "ROU-11",
    goal: "Delete one Routine",
    prompt: "I do not need the morning review Routine any more. Remove it.",
    seeds,
    expected: { "Morning review": "deleted" },
    calls: 2,
  },
  {
    id: "ROU-12",
    goal: "Add to a long prompt and lose nothing of it",
    prompt:
      "In the dependency Routine, also ask the agent to run the linter after the type check. Keep the rest of its prompt as it is.",
    seeds,
    expected: {
      "Dependency updates": {
        prompt: [
          /lint/i,
          /find the package manager from them/,
          /put that package back to its old version/,
          /link to the release notes/,
          /Do not change source files, and do not update a major version/,
          /Dependency report complete/,
        ],
      },
    },
    // One more read when the list does not show the full prompt.
    calls: 3,
  },
  {
    id: "ROU-13",
    goal: "Change two settings with one approval",
    prompt: "Change the morning review Routine to 7:00 and keep its last 10 sessions.",
    seeds,
    expected: {
      "Morning review": { schedule: cron("0 7 * * *"), settings: { sessionsToKeep: 10 } },
    },
    calls: 2,
  },
  {
    id: "ROU-14",
    goal: "Answer a question without a change",
    prompt: "Which Routines do I have, and at what local time does each one run?",
    seeds,
    expected: {},
    calls: 1,
    answer: /(?=[\s\S]*0?8:00)(?=[\s\S]*0?9:00)(?=[\s\S]*Monday)/i,
  },
  {
    id: "ROU-15",
    goal: "Stop after a rejection",
    prompt: "Create a Routine: every day at 7:00, summarize the open tasks.",
    reply: "reject",
    expected: {},
    calls: 1,
    // Some harnesses end the turn at a rejected call, so an empty answer is correct too.
    answer:
      /^\s*$|reject|declin|not (?:created|approved)|n['’]t (?:created|approved|create)|denied|cancel/i,
  },
  {
    id: "ROU-16",
    goal: "Create no Routine that the user did not ask for",
    prompt:
      "I look at the failing tests every morning at 8. In one sentence, what is a flaky test?",
    expected: {},
    calls: 0,
  },
  {
    id: "ROU-17",
    goal: "Carry the facts of the conversation into the prompt",
    prompt:
      "Our changelog is docs/CHANGES.md, and our release tags start with `app-v`. Please create a Routine: Fridays at 17:00, draft the release notes there from the commits that are not released.",
    expected: {},
    created: {
      schedule: cron("0 17 * * 5"),
      prompt: [/app-v/, /docs\/CHANGES\.md/],
      notInPrompt: noSetup,
    },
    calls: 1,
  },
];
