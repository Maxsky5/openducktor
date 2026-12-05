import { describe, expect, test } from "bun:test";
import { settingsSnapshotSchema, workflowConditionSchema } from "@openducktor/contracts";
import { z } from "zod";
import { readWire } from "./wire-reader";

const part = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string() }),
  z.strictObject({ type: z.literal("tool"), state: z.enum(["running", "done"]) }),
]);
const message = z.strictObject({
  id: z.string(),
  parts: z.array(part).min(1),
  meta: z.strictObject({ origin: z.enum(["user", "system"]) }).optional(),
});

describe("readWire", () => {
  test("drops fields that a newer host adds, at every depth", () => {
    expect(
      readWire(z.array(message), [
        {
          id: "m1",
          added: true,
          parts: [{ type: "text", text: "hi", added: 1 }],
          meta: { origin: "user", added: "x" },
        },
      ]),
    ).toEqual({
      status: "read",
      data: [{ id: "m1", parts: [{ type: "text", text: "hi" }], meta: { origin: "user" } }],
      dropped: false,
    });
  });

  test("drops list items with a variant or an enum value that a newer host adds", () => {
    const read = readWire(message, {
      id: "m1",
      parts: [
        { type: "text", text: "kept" },
        { type: "image", url: "x" },
        { type: "tool", state: "paused" },
      ],
    });
    expect(read).toEqual({
      status: "read",
      data: { id: "m1", parts: [{ type: "text", text: "kept" }] },
      dropped: true,
    });
  });

  test("reports a newer value outside a list", () => {
    expect(readWire(part, { type: "image" }).status).toBe("newer");
    expect(
      readWire(message, { id: "m1", parts: [{ type: "text", text: "a" }], meta: { origin: "bot" } })
        .status,
    ).toBe("newer");
  });

  test("keeps other failures", () => {
    expect(readWire(message, { id: "m1", parts: [{ type: "text", text: 3 }] }).status).toBe(
      "invalid",
    );
    expect(readWire(message, { parts: [] }).status).toBe("invalid");
    expect(readWire(part, {}).status).toBe("invalid");
    expect(readWire(part, "text").status).toBe("invalid");
    expect(readWire(z.strictObject({ name: z.string().min(2) }), { name: "a" }).status).toBe(
      "invalid",
    );
  });

  test("reads a theme of a newer host as the system theme, and still needs a theme", () => {
    const read = readWire(settingsSnapshotSchema, { theme: "aurora" });
    expect(read.status === "read" && read.data.theme).toBe("system");
    expect(readWire(settingsSnapshotSchema, {}).status).toBe("invalid");
  });

  test("leaves the contract schema strict for host input", () => {
    readWire(message, { id: "m1", parts: [{ type: "text", text: "a" }] });
    expect(
      message.safeParse({ id: "m1", parts: [{ type: "text", text: "a" }], added: 1 }).success,
    ).toBe(false);
  });

  test("reads a recursive schema", () => {
    const condition = { all: [true, { not: false, added: 1 }] };
    expect(readWire(workflowConditionSchema, condition)).toEqual({
      status: "read",
      data: { all: [true, { not: false }] },
      dropped: false,
    });
  });
});

test("reports newer data when a check across a list fails after a dropped item", () => {
  const counted = z
    .strictObject({ count: z.number(), parts: z.array(part) })
    .refine((value) => value.parts.length === value.count);
  const value = { count: 2, parts: [{ type: "text", text: "a" }, { type: "image" }] };
  expect(readWire(counted, value).status).toBe("newer");
  expect(readWire(counted, { count: 2, parts: [{ type: "text", text: "a" }] }).status).toBe(
    "invalid",
  );
});

test("reports newer data when the items that stay break the list checks", () => {
  const known = z.array(z.enum(["known"])).min(1);
  expect(readWire(known, ["future"]).status).toBe("newer");
  expect(readWire(known, ["known", "future"])).toEqual({
    status: "read",
    data: ["known"],
    dropped: true,
  });
});

test("reports a newer value of a union with a template literal", () => {
  const kind = z.union([z.enum(["task.done"]), z.templateLiteral(["workflow.", z.string()])]);
  expect(readWire(kind, "agent.future").status).toBe("newer");
  expect(readWire(kind, 5).status).toBe("invalid");
});

describe("readWire unions", () => {
  test("takes the branch that knows the fields, not an earlier branch that drops them", () => {
    const context = z.union([
      z.strictObject({}),
      z.strictObject({ taskId: z.string(), repoPath: z.string() }),
    ]);
    expect(readWire(context, { taskId: "t1", repoPath: "/r" })).toEqual({
      status: "read",
      data: { taskId: "t1", repoPath: "/r" },
      dropped: false,
    });
    expect(readWire(context, { taskId: "t1", repoPath: "/r", added: 1 })).toEqual({
      status: "read",
      data: { taskId: "t1", repoPath: "/r" },
      dropped: false,
    });
  });

  test("counts dropped items only in the branch that the union takes", () => {
    const list = z.union([
      z.strictObject({ items: z.array(z.enum(["a"])), kind: z.literal("x") }),
      z.strictObject({ items: z.array(z.string()) }),
    ]);
    expect(readWire(list, { items: ["a", "b"] })).toEqual({
      status: "read",
      data: { items: ["a", "b"] },
      dropped: false,
    });
  });

  test("reports a newer variant of a union without a discriminator", () => {
    const event = z.union([
      z.strictObject({ kind: z.literal("a"), x: z.string() }),
      z.strictObject({ kind: z.literal("b"), y: z.string() }),
    ]);
    expect(readWire(event, { kind: "c", z: 1 }).status).toBe("newer");
    expect(readWire(event, { kind: "a" }).status).toBe("invalid");
  });
});

test("reads every contract schema, so a Zod upgrade cannot break the reader unseen", async () => {
  const contracts = await import("@openducktor/contracts");
  const schemas: z.ZodType[] = Object.values(contracts).filter(
    (value) => value instanceof z.ZodType,
  );
  expect(schemas.length).toBeGreaterThan(500);
  for (const schema of schemas)
    for (const value of [{}, [], "x", null]) expect(() => readWire(schema, value)).not.toThrow();
});
