import { expect, test } from "bun:test";
import { HostBrowserClientError } from "@openducktor/host-client";
import { createStagedFiles } from "../platform/staged-files";
import { answerBrowserPrompt, uploadBrowserFiles } from "./browser-prompts";

const ref = { runnerId: "runner", tabId: "tab", promptId: "chooser" };
const file = { size: 10, name: "first.txt", type: "text/plain" };

test("only a prompt that another view already answered can disappear without an error", async () => {
  const answer = (cause: Error) =>
    answerBrowserPrompt(
      {
        browserPromptAnswer: async () => {
          throw cause;
        },
      },
      ref,
      ref.promptId,
      { kind: "permission", allow: true },
    );
  await answer(
    new HostBrowserClientError({ code: "browser_prompt_not_found", message: "Answered" }, null),
  );
  await expect(
    answer(new HostBrowserClientError({ code: "browser_action_failed", message: "Failed" }, null)),
  ).rejects.toThrow("Failed");
});

test("the entire selection must fit before the first upload", async () => {
  let staged = 0;
  const stage = async () => String(++staged);
  const select = (files: (typeof file)[]) =>
    uploadBrowserFiles(ref, true, files, stage, async () => {});
  await expect(select(Array.from({ length: 21 }, () => file))).rejects.toThrow("20");
  await expect(select([file, { ...file, size: 32 * 1024 * 1024 + 1 }])).rejects.toThrow("32 MiB");
  expect(staged).toBe(0);
});

test("a failed second file cancels the chooser that owns the first file", async () => {
  const answers: unknown[] = [];
  const stagedFiles = createStagedFiles(async (item, runnerId, chooser) => {
    if (item.name === "second.txt") throw new Error("Cannot read file");
    expect({ runnerId, ...chooser }).toEqual(ref);
    return "/staged/first.txt";
  });
  await expect(
    uploadBrowserFiles(
      ref,
      true,
      [file, { ...file, name: "second.txt" }],
      stagedFiles.stage,
      async (answer) => {
        answers.push(answer);
      },
    ),
  ).rejects.toThrow("Cannot read file");
  expect(answers).toEqual([{ kind: "file_chooser", paths: [] }]);
  expect(stagedFiles.localFile(ref.runnerId, { path: "/staged/first.txt" })).toBeNull();
});
