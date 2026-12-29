import { expect, test } from "bun:test";
import {
  agentSessionLiveEnvelopeSchema,
  browserHostEventSchema,
  HOST_COMMAND_RESULT_SCHEMAS,
  type HostCommandInputRecord,
  hostRuntimeEventSchema,
  RELAYED_RUNNER_COMMANDS,
  usageIndexProgressSchema,
} from "@openducktor/contracts";
import { LIVE_OPERATIONS, SERVER_REQUESTS } from "@openducktor/contracts/runner-link";
import type { z } from "zod";
import { resourceScope } from "./resource-scope";

type Schema = z.core.$ZodType;

const OWNER_FIELDS = new Set(["runnerId", "workspaceId", "workspaceIds"]);

/** The path of each owner field in the values of `schema`. */
const ownerPaths = (schema: Schema, path: string[] = [], parents: Schema[] = []): string[][] => {
  if (parents.includes(schema)) return [];
  const read = (child: Schema, next = path) => ownerPaths(child, next, [...parents, schema]);
  // SAFETY: Zod creates each schema of the contracts, and `$ZodTypes` lists its schema types.
  const { def } = (schema as z.core.$ZodTypes)._zod;
  switch (def.type) {
    case "object":
      return Object.entries(def.shape).flatMap(([key, value]) =>
        OWNER_FIELDS.has(key) ? [[...path, key]] : read(value, [...path, key]),
      );
    case "record":
      return read(def.valueType, [...path, "*"]);
    case "array":
      return read(def.element);
    case "tuple":
      return def.items.flatMap((item) => read(item));
    case "union":
      return def.options.flatMap((option) => read(option));
    case "intersection":
      return [...read(def.left), ...read(def.right)];
    case "pipe":
      return [...read(def.in), ...read(def.out)];
    case "lazy":
      return read(def.getter());
    case "optional":
    case "nullable":
    case "nonoptional":
    case "default":
    case "prefault":
    case "readonly":
    case "catch":
      return read(def.innerType);
    default:
      return [];
  }
};

const isChecked = (path: string[]) => {
  const field = path.at(-1);
  const owner = field === "workspaceIds" ? ["owner"] : "owner";
  const [name = "", ...parents] = path.toReversed();
  const value = parents.reduce<HostCommandInputRecord>((child, key) => ({ [key]: child }), {
    [name]: owner,
  });
  const { runnerIds, workspaceIds } = resourceScope(value);
  return (field === "runnerId" ? runnerIds : workspaceIds).has("owner");
};
const unchecked = (schema: Schema) => [
  ...new Set(
    ownerPaths(schema)
      .filter((path) => !isChecked(path))
      .map((path) => path.join(".")),
  ),
];

// A field that fails here can name a resource of another runner. Add its name to `resources`.
test.each([
  ...Object.entries(SERVER_REQUESTS).map(([name, { input }]) => [name, input] as const),
  ["agent-session-live-event", agentSessionLiveEnvelopeSchema],
  ["browser-event", browserHostEventSchema],
  ["runtime-changed", hostRuntimeEventSchema],
  ["usage-index-progress", usageIndexProgressSchema],
] as const)("checks each owner that a runner sends in %s", (_name, schema) => {
  expect(unchecked(schema)).toEqual([]);
});

test.each([
  ...Object.entries(LIVE_OPERATIONS).map(([name, { result }]) => [name, result] as const),
  ...RELAYED_RUNNER_COMMANDS.map((name) => [name, HOST_COMMAND_RESULT_SCHEMAS[name]] as const),
])("checks each runner that the result of %s names", (_name, schema) => {
  expect(unchecked(schema).filter((path) => path.endsWith("runnerId"))).toEqual([]);
});

test("finds the owner of a nested resource", () => {
  const paths = ownerPaths(browserHostEventSchema).map((path) => path.join("."));
  expect(paths).toContain("tab.runnerId");
  expect(paths).toContain("tab.owner.workspaceId");
});
