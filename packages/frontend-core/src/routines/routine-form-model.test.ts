import { expect, test } from "bun:test";
import { HostInvokeError } from "@openducktor/host-client";
import {
  createFileReferenceSegment,
  createSkillReferenceSegment,
  createTextSegment,
} from "../drafts/agent-chat-composer-draft";
import { createRoutineFixture } from "../test-support/routine-fixture";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import {
  firstRoutineFormError,
  newRoutineFormValues,
  readRoutineForm,
  refusedRoutineSetting,
  routineFormChanges,
  routineFormValues,
  routineScheduleOf,
} from "./routine-form-model";
import { routinePromptText } from "./routine-prompt";

const routine = createRoutineFixture({
  settings: {
    prompt: 'Read @"docs/my notes.md" and @src/app.ts.\n\nThen report.',
    schedule: {
      kind: "weekly",
      days: ["monday", "friday"],
      time: "08:30",
      timeZone: "Europe/Paris",
    },
    sessionsToKeep: null,
  },
});
const { settings } = routine;
const noDefaults = { model: null, runnerId: null, targetBranch: null };

test("a saved Routine reads back from its form without a change", () => {
  const values = routineFormValues(routine);
  const read = readRoutineForm(values, noDefaults);
  expect(read.errors).toBeNull();
  expect(routineFormChanges(routine, read.settings!, false)).toEqual({});
});

test("an edit sends only the settings that changed", () => {
  const values = routineFormValues(routine);
  const read = readRoutineForm(
    { ...values, schedule: { ...values.schedule, kind: "daily", time: "09:00" } },
    noDefaults,
  );
  expect(routineFormChanges(routine, read.settings!, false)).toEqual({
    schedule: { kind: "daily", time: "09:00", timeZone: "Europe/Paris" },
  });
});

test("a date that is missing beside a time names only the date", () => {
  const values = newRoutineFormValues("repo");
  const messageOf = (date: string, time: string) =>
    readRoutineForm(
      { ...values, schedule: { ...values.schedule, kind: "once", date, time } },
      noDefaults,
    ).errors?.["schedule.localDateTime"];
  expect(messageOf("", "08:00")).toBe("Enter a date.");
  expect(messageOf("2027-06-01", "")).toBe("Enter a date and a time.");
});

test("a new form takes the defaults and names each missing field", () => {
  const values = newRoutineFormValues("repo");
  const empty = readRoutineForm(values, noDefaults);
  expect(empty.errors).toEqual({
    name: "Enter a name.",
    prompt: "Enter a prompt.",
    model: "Select a model.",
    runnerId: "Select a runner.",
    targetBranch: "Select a target branch.",
  });
  expect(firstRoutineFormError(empty.errors!)).toBe("name");

  const complete = readRoutineForm(
    { ...values, name: "Audit", prompt: { segments: [createTextSegment("Run the audit.")] } },
    { model: settings.model, runnerId: TEST_RUNNER_ID, targetBranch: { branch: "main" } },
  );
  expect(complete.settings).toMatchObject({
    name: "Audit",
    prompt: "Run the audit.",
    schedule: { kind: "daily", time: "08:00" },
    workLocation: "new_worktree",
    sessionsToKeep: 5,
  });
});

test("a new worktree refuses the tracked upstream as its target branch", () => {
  const values = { ...routineFormValues(routine), targetBranch: { branch: "@{upstream}" } };
  expect(readRoutineForm(values, noDefaults).errors?.targetBranch).toBeString();
  expect(
    readRoutineForm({ ...values, workLocation: "current_checkout" }, noDefaults).errors,
  ).toBeNull();
});

test("an incomplete schedule has no preview and shows its field", () => {
  const values = routineFormValues(routine);
  const schedule = { ...values.schedule, kind: "hourly" as const, minute: "75" };
  expect(routineScheduleOf(schedule)).toBeNull();
  expect(readRoutineForm({ ...values, schedule }, noDefaults).errors).toEqual({
    "schedule.minute": "Enter a minute from 0 through 59.",
  });
  expect(routineScheduleOf({ ...schedule, minute: "15" })).toEqual({
    kind: "hourly",
    minute: 15,
    timeZone: "Europe/Paris",
  });
});

test("the prompt keeps its references in the form that the host resolves", () => {
  const file = (path: string) =>
    createFileReferenceSegment({ id: path, path, name: path, kind: "default" });
  expect(
    routinePromptText({
      segments: [
        createTextSegment("Use "),
        createSkillReferenceSegment({ id: "deslop", name: "deslop", path: "/skills/deslop" }),
        createTextSegment(" on "),
        file("docs/my notes.md"),
        createTextSegment(" and "),
        file("src/app.ts"),
      ],
    }),
  ).toBe('Use $deslop on @"docs/my notes.md" and @src/app.ts');
});

test("a refused setting shows beside its field, and another failure does not", () => {
  const refused = (field: string) =>
    new HostInvokeError("Pick another one.", null, undefined, undefined, {
      reason: "routine_setting_refused",
      field,
    });
  expect(refusedRoutineSetting(refused("schedule.expression"))).toEqual({
    "schedule.expression": "Pick another one.",
  });
  expect(refusedRoutineSetting(refused("unknown"))).toBeNull();
  expect(refusedRoutineSetting(new Error("The host stopped."))).toBeNull();
});
