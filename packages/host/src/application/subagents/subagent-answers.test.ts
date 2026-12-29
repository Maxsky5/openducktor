import { expect, test } from "bun:test";
import { Effect, Deferred } from "effect";
import { createSubagentCoordinator } from "./subagent-coordinator";
import { invalidAnswer } from "./subagent-input";
import { setupSubagentTests, transcript, request } from "./test-support/coordinator";
import { onTestRunner, runOnTestRunner } from "../../test-support/test-runner";

const fixture = setupSubagentTests();
const run = runOnTestRunner;

test("parent answers follow question order and use the option value when present", () => {
  const request = {
    requestId: "size-and-color",
    questions: [
      {
        header: "Size",
        question: "Which size?",
        custom: false,
        options: [{ label: "Small", value: "s", description: "" }],
      },
      {
        header: "Color",
        question: "Which color?",
        custom: false,
        options: [{ label: "Blue", description: "" }],
      },
    ],
  };
  expect(invalidAnswer(request, [["s"], ["Blue"]])).toBeNull();
  expect(invalidAnswer(request, [["Small"], ["Blue"]])).not.toBeNull();
  expect(invalidAnswer(request, [["Blue"], ["s"]])).not.toBeNull();
});

test("a question that outlives the turn stays answerable on the same run", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.sent[0]!;
  const state = h.snapshot(child);
  state.pendingQuestions = [
    {
      requestId: "background",
      blocking: false,
      questions: [{ header: "review", question: "Scope?", options: [] }],
    },
  ];
  h.upsert(child);
  await h.end(child, "Work so far");
  await h.flush();
  const current = await h.get(first.subagentId);
  expect(current).toMatchObject({ status: "waiting", waitingFor: ["question"] });
  expect(h.notices).toHaveLength(1);
  await run(
    h.host.tools.odt_answer_subagent_question(h.caller, {
      subagentId: first.subagentId,
      runId: first.runId,
      requestId: current.questions[0]!.requestId,
      answers: [["Code"]],
    }),
  );
  state.pendingQuestions = [];
  state.activity = "running";
  h.upsert(child);
  const event = await run(h.accept({ ...child, submissionId: "answer" }));
  h.host.observe([
    transcript({ ...event, sessionRef: child, resolvedQuestionRequestIds: ["background"] }),
  ]);
  await h.end(child, "Full answer");
  await h.flush();
  expect(await h.get(first.subagentId)).toMatchObject({
    runId: first.runId,
    status: "succeeded",
    preview: "Full answer",
  });
  expect(h.notices).toHaveLength(2);
});

test("a turn that ends before its last input clears retains its reply", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.sent[0]!;
  const state = h.snapshot(child);
  state.pendingQuestions = [
    {
      requestId: "q",
      blocking: false,
      questions: [{ header: "Code", question: "OK?", options: [] }],
    },
  ];
  h.upsert(child);
  await h.end(child, "Finished");
  expect((await h.get(first.subagentId)).status).toBe("waiting");
  state.pendingQuestions = [];
  h.upsert(child);
  await h.flush();
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "succeeded",
    preview: "Finished",
    delivery: "delivered",
  });
  expect(h.notices).toHaveLength(1);
});

test("a question that clears before issue does not block the next sibling", async () => {
  const h = await fixture();
  await h.start();
  await h.start({ ...request, clientRequestId: "next" });
  await h.flush();
  const [first, second] = h.sent;
  h.control.paused = true;
  for (const child of h.sent) {
    h.snapshot(child).pendingQuestions = [
      { requestId: "q", questions: [{ header: "Code", question: "OK?", options: [] }] },
    ];
    h.upsert(child);
  }
  await h.flush();
  h.control.paused = false;
  h.host.queues.queueChanged(h.parent, false);
  h.control.beforeNotice = () => {
    delete h.control.beforeNotice;
    h.snapshot(first!).pendingQuestions = [];
    h.upsert(first!);
  };
  await h.flush();
  expect(h.notices).toHaveLength(1);
  expect(JSON.stringify(h.notices[0]!.parts)).toContain(second!.submissionId!);
});

test("a question too large for a wait still reaches the parent once by reference", async () => {
  const h = await fixture();
  const wait = h.start({ ...request, mode: "wait" });
  await run(Deferred.await(h.firstSend));
  await h.flush();
  const child = h.sent[0]!;
  const question = "Which? " + "x".repeat(4096);
  h.snapshot(child).pendingQuestions = [
    { requestId: "q", questions: [{ header: "Test", question, options: [] }] },
  ];
  h.upsert(child);
  await expect(wait).resolves.toMatchObject({
    returned: "input",
    run: { status: "waiting", waitingFor: ["question"], questions: [] },
  });
  await h.flush();
  const status = await h.get(h.host.listRuns(h.scope)[0]!.run.subagentId);
  expect(status.questions[0]?.questions[0]?.question).toBe(question);
  expect(h.notices).toHaveLength(1);
  expect(JSON.stringify(h.notices[0]?.parts)).toContain(status.questions[0]!.requestId);
});

test("mixed private questions stay private and only one answer can reach a current ordinary request", async () => {
  const h = await fixture();
  const wait = h.start({ ...request, mode: "wait" });
  await run(Deferred.await(h.firstSend));
  await h.flush();
  const child = h.sent[0]!;
  const state = h.snapshot(child);
  const item = {
    header: "Test",
    question: "Which?",
    options: [{ label: "A", description: "A" }],
    custom: false,
  };
  state.pendingQuestions = [
    { requestId: "q", requestInstanceId: "one", blocking: false, questions: [item] },
    { requestId: "secret", questions: [item, { ...item, secret: true, question: "Password?" }] },
  ];
  h.upsert(child);
  const reply = await wait;
  if (reply.returned !== "input") throw new Error("Expected question");
  expect(reply.run.questions).toHaveLength(1);
  expect(reply.run.pendingInput).toEqual([
    { kind: "question", blocking: false, parentCanAnswer: true },
    { kind: "question", blocking: true, parentCanAnswer: false },
  ]);
  expect(JSON.stringify(reply)).not.toContain("Password");
  const key = {
    subagentId: reply.run.subagentId,
    runId: reply.run.runId,
    requestId: reply.run.questions[0]!.requestId,
  };
  const answer = (value: string) =>
    run(h.host.tools.odt_answer_subagent_question(h.caller, { ...key, answers: [[value]] }));
  await expect(answer("B")).rejects.toThrow("listed option");
  const human = () =>
    run(
      h.host.replyQuestion({
        ...child,
        requestId: "q",
        requestInstanceId: "one",
        answers: [["A"]],
      }),
    );
  const answers = await Promise.allSettled([answer("A"), human()]);
  expect(answers.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  expect(h.replies).toHaveLength(1);
  expect(h.replies[0]).toMatchObject({ requestId: "q", blocking: false, answers: [["A"]] });
  expect((await h.get(key.subagentId)).pendingInput).toHaveLength(2);
  state.pendingQuestions = [{ requestId: "q", requestInstanceId: "two", questions: [item] }];
  h.upsert(child);
  await expect(answer("A")).rejects.toThrow("no longer");
  await expect(human()).rejects.toThrow("no longer");
  state.pendingQuestions = [];
  h.upsert(child);
  await h.flush();
  expect(h.notices).toHaveLength(0);
});

test.each([false, true])(
  "a user can answer the current private request once without an instance ID (restart %s)",
  async (restart) => {
    const h = await fixture();
    const launch = await h.start();
    if (launch.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const child = h.sent[0]!;
    h.snapshot(child).pendingQuestions = [
      {
        requestId: "q",
        requestInstanceId: "one",
        questions: [{ header: "Account", question: "Private?", secret: true, options: [] }],
      },
    ];
    const host = restart ? createSubagentCoordinator(h.deps) : h.host;
    const input = { ...child, requestId: "q", answers: [["private"]] };
    await expect(run(host.replyQuestion({ ...input, requestInstanceId: "old" }))).rejects.toThrow(
      "no longer",
    );
    await run(host.replyQuestion(input));
    await expect(run(host.replyQuestion(input))).rejects.toThrow("no longer");
    const status = () => run(host.tools.odt_get_subagent(h.caller, launch));
    expect((await status()).pendingInput).toHaveLength(1);
    expect(host.listRuns(h.scope)[0]?.run.pendingInput).toHaveLength(1);
    h.snapshot(child).pendingQuestions = [];
    host.observe([{ type: "session_upsert", session: h.snapshot(child) }]);
    expect((await status()).pendingInput).toHaveLength(0);
    if (restart) {
      expect((await status()).status).toBe("unconfirmed");
      expect(host.listRuns(h.scope)).toEqual([]);
    }
    await h.flush();
    expect(h.replies).toHaveLength(1);
    expect(h.notices).toHaveLength(0);
    expect(JSON.stringify(h.published)).not.toContain("private");
  },
);

test("a failed answer remains visible on its occurrence until confirmed resolution", async () => {
  const h = await fixture();
  const started = await h.start();
  if (started.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.sent[0]!;
  const state = h.snapshot(child);
  state.pendingQuestions = [
    {
      requestId: "q",
      requestInstanceId: "one",
      questions: [{ header: "review", question: "Which?", options: [] }],
    },
  ];
  h.upsert(child);
  const input = { ...child, requestId: "q", requestInstanceId: "one", answers: [["A"]] };
  h.control.answerFailure = "Unable to send the answer.";
  await expect(run(h.host.replyQuestion(input))).rejects.toThrow("Unable to send");
  const failed = await h.get(started.subagentId);
  expect(failed.problem?.reason).toContain("Unable to send");
  expect(failed.questions).toHaveLength(1);
  delete h.control.answerFailure;
  await run(h.host.replyQuestion(input));
  expect((await h.get(started.subagentId)).pendingInput).toHaveLength(1);
  state.pendingQuestions = [];
  h.upsert(child);
  await h.flush();
  expect((await h.get(started.subagentId)).problem).toBeUndefined();
  expect(h.notices).toHaveLength(0);
});

test.each([true, false])(
  "cancelling an issued parent reply preserves its outcome (refused %s)",
  async (refused) => {
    const h = await fixture();
    const started = await h.start();
    if (started.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const child = h.sent[0]!;
    h.snapshot(child).pendingQuestions = [
      { requestId: "q", questions: [{ header: "review", question: "Which?", options: [] }] },
    ];
    h.upsert(child);
    const question = (await h.get(started.subagentId)).questions[0]!;
    const entered = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    h.control.beforeAnswer = Deferred.succeed(entered, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
    );
    if (refused) h.control.answerFailure = "Reply refused";
    const controller = new AbortController();
    const sending = Effect.runPromiseExit(
      onTestRunner(
        h.host.tools.odt_answer_subagent_question(h.caller, {
          subagentId: started.subagentId,
          runId: started.runId,
          requestId: question.requestId,
          answers: [["parent"]],
        }),
      ),
      { signal: controller.signal },
    );
    await run(Deferred.await(entered));
    controller.abort();
    await run(Deferred.succeed(release, undefined));
    await sending;
    delete h.control.answerFailure;
    const human = () =>
      run(h.host.replyQuestion({ ...child, requestId: "q", answers: [["user"]] }));
    if (refused) {
      expect((await h.get(started.subagentId)).problem?.reason).toBe("Reply refused");
      await human();
    } else await expect(human()).rejects.toThrow("no longer");
    expect(h.replies.map((r) => r.answers)).toEqual([[[refused ? "user" : "parent"]]]);
  },
);

test("one question notice can steer a safe parent and does not count as final delivery", async () => {
  const h = await fixture();
  const reply = await h.start();
  if (reply.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  h.snapshot(h.parent).activity = "running";
  const child = h.child(reply.subagentId);
  const state = h.snapshot(child);
  state.pendingQuestions = [
    {
      requestId: "q",
      blocking: false,
      questions: [{ header: "review", question: "Scope?", options: [] }],
    },
  ];
  h.upsert(child);
  h.upsert(child);
  await h.flush();
  expect(h.notices).toHaveLength(1);
  expect(h.notices[0]).toMatchObject({ delivery: "steer", resolvedQuestionRequestIds: [] });
  expect((await h.get(reply.subagentId)).status).toBe("active");
  state.pendingQuestions = [];
  h.upsert(child);
  await h.end(child, "Final");
  await h.flush();
  expect(h.notices).toHaveLength(2);
  expect(JSON.stringify(h.notices[1])).toContain("Final");
});
