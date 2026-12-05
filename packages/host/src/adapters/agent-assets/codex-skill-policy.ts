import { join } from "node:path";
import type { AgentAssetOptions } from "@openducktor/contracts";
import { Effect } from "effect";
import { isMap } from "yaml";
import type { AgentAssetStore } from "../../ports/runtime-agent-asset-port";
import {
  CODEX_IMPLICIT_PATH,
  CODEX_SKILL_POLICY_FILE,
  codexImplicitInvocation,
} from "./agent-asset-settings";
import { readAssetText, removeAssetPath, writeAssetText } from "./asset-files";
import { flag, parseOrFail, parseOrFix } from "./asset-store-support";
import { type NativeValue, parseYamlDocument, readJsonPath, yamlFields } from "./native-documents";
import { CODEX_POLICY_OPTION_KEYS, optionPath, readOptions } from "./native-options";

/** The fields of `agents/openai.yaml` that OpenDucktor edits: the invocation and the options. */
type PolicyFields = { readonly implicit: boolean | undefined; readonly options: AgentAssetOptions };

const readPolicy = (path: string) =>
  readAssetText(path).pipe(
    Effect.flatMap((file) =>
      file
        ? parseOrFail("skill.read", path, (): PolicyFields => {
            const fields = yamlFields(parseYamlDocument(file.text, path));
            return {
              implicit: flag.parse(readJsonPath(fields, CODEX_IMPLICIT_PATH)),
              options: readOptions(fields, CODEX_POLICY_OPTION_KEYS),
            };
          })
        : Effect.succeed<PolicyFields>({ implicit: undefined, options: {} }),
    ),
  );

type PolicyChange = readonly [path: ReadonlyArray<string>, value: NativeValue | undefined];

const editCodexPolicy = (path: string, root: string | null, changes: ReadonlyArray<PolicyChange>) =>
  Effect.gen(function* () {
    const file = yield* readAssetText(path);
    if (!file && changes.every(([, value]) => value === undefined)) return;
    const text = yield* parseOrFix("invocation", path, () => {
      const document = parseYamlDocument(file?.text ?? "", path);
      for (const [fieldPath, value] of changes) {
        if (value !== undefined) {
          const current = readJsonPath(yamlFields(document), fieldPath);
          if (JSON.stringify(current) !== JSON.stringify(value)) document.setIn(fieldPath, value);
          continue;
        }
        if (!document.hasIn(fieldPath)) continue;
        document.deleteIn(fieldPath);
        for (let depth = fieldPath.length - 1; depth > 0; depth -= 1) {
          const parent = document.getIn(fieldPath.slice(0, depth), true);
          if (!isMap(parent) || parent.items.length > 0) break;
          document.deleteIn(fieldPath.slice(0, depth));
        }
      }
      return isMap(document.contents) && document.contents.items.length > 0
        ? document.toString()
        : null;
    });
    if (text === null) {
      if (file) yield* removeAssetPath(path, root);
      return;
    }
    if (text === file?.text) return;
    yield* writeAssetText({ path, text, expectedRevision: file?.revision ?? null, root });
  });

const isPolicyKey = (key: string) => CODEX_POLICY_OPTION_KEYS.includes(key);

/**
 * Adds the `agents/openai.yaml` file of a Codex skill to a skill store: the implicit invocation
 * policy and the options that Codex reads there, such as `interface.display_name`.
 */
export const withCodexSkillPolicy = (store: AgentAssetStore): AgentAssetStore => {
  const policyPath = (key: string) => join(store.path, key, CODEX_SKILL_POLICY_FILE);
  return {
    ...store,
    list: () =>
      store.list().pipe(
        Effect.flatMap((entries) =>
          Effect.forEach(
            entries,
            (entry) =>
              readPolicy(policyPath(entry.key)).pipe(
                Effect.map(({ implicit, options }) => {
                  if (entry.content.kind !== "skill") return entry;
                  const { content } = entry;
                  return {
                    ...entry,
                    content: {
                      ...content,
                      invocation: implicit === false ? ("user_only" as const) : content.invocation,
                      native: {
                        ...content.native,
                        options: { ...content.native.options, ...options },
                      },
                    },
                  };
                }),
              ),
            { concurrency: "unbounded" },
          ),
        ),
      ),
    write: (write) => {
      const options = Object.fromEntries(
        Object.entries(write.options).filter(([key]) => !isPolicyKey(key)),
      );
      return store
        .write({ ...write, options })
        .pipe(
          Effect.tap(({ key }) =>
            write.draft.kind === "skill"
              ? editCodexPolicy(policyPath(key), store.root, [
                  [CODEX_IMPLICIT_PATH, codexImplicitInvocation(write.draft.invocation)],
                  ...CODEX_POLICY_OPTION_KEYS.map((option): PolicyChange => [
                    optionPath(option),
                    write.options[option],
                  ]),
                ])
              : Effect.void,
          ),
        );
    },
  };
};
