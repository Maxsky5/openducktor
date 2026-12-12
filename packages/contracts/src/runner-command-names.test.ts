import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { RUNNER_COMMAND_INPUT_SCHEMAS } from "./index";

/** The object forms that a command input can take at its top level. */
const topLevelObjects = (schema: z.core.$ZodType): z.ZodObject[] => {
  if (schema instanceof z.ZodObject) return [schema];
  if (schema instanceof z.ZodUnion) return schema.options.flatMap(topLevelObjects);
  if (schema instanceof z.ZodPipe) return topLevelObjects(schema.in);
  throw new Error(`Add the ${schema._zod.def.type} form to topLevelObjects.`);
};

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

describe("RUNNER_COMMAND_NAMES", () => {
  test.each(Object.entries(RUNNER_COMMAND_INPUT_SCHEMAS))(
    "%s requires a top-level runnerId",
    (_command, schema) => {
      for (const object of topLevelObjects(schema)) {
        const runnerId = object.shape.runnerId;
        expect(runnerId).toBeDefined();
        expect(runnerId?.safeParse(undefined).success).toBe(false);
        expect(runnerId?.safeParse(RUNNER_ID).success).toBe(true);
      }
    },
  );
});
