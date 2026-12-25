import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { getListedPlainInputSchema } from "./listed-tool-schema";

describe("getListedPlainInputSchema", () => {
  test("writes nullable fields as type unions and compacts named definitions", () => {
    const node = z.strictObject({ id: z.string().min(1) }).meta({ id: "listedNode" });
    const schema = z.strictObject({
      name: z.string().min(1).nullable().optional().describe("null clears it."),
      tone: z.enum(["calm", "loud"]).nullable(),
      node: node.nullable(),
      nodes: z.array(node),
    });

    expect(getListedPlainInputSchema(schema)).toEqual({
      type: "object",
      properties: {
        name: { description: "null clears it.", type: ["string", "null"] },
        tone: { type: ["string", "null"], enum: ["calm", "loud", null] },
        node: { anyOf: [{ $ref: "#/$defs/listedNode" }, { type: "null" }] },
        nodes: { type: "array", items: { $ref: "#/$defs/listedNode" } },
      },
      required: ["tone", "node", "nodes"],
      $defs: {
        listedNode: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      },
    });
  });
});
