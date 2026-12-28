import { testRule } from "../test-support/rule-tester.ts";
import { noForbiddenTermInSymbolNamesRule } from "./no-shape-in-symbol-names.ts";


testRule("anti-slop/no-shape-in-symbol-names", noForbiddenTermInSymbolNamesRule, {
  valid: ["schema.shape", "schema?.shape"],
  invalid: [
    {
      code: "const responseShape = {};",
      errors: [{ messageId: "forbiddenSymbolName" }],
    },
  ],
}, { extension: "ts" });
