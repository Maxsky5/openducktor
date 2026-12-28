import { testRule } from "../../test-support/rule-tester.ts";

import { noLengthCheckBeforeLoopRule } from "./no-length-check-before-loop.ts";

const errors = [{ messageId: "uselessCheck" }];

testRule("lint-gaps/no-length-check-before-loop", noLengthCheckBeforeLoopRule, {
  valid: [
    "if (list.length > 0) { for (const item of list) use(item); } else { empty(); }",
    "if (list.length > 0) { for (const item of list) use(item); done(); }",
    "if (list.length > 1) { for (const item of list) use(item); }",
    "if (list.length > 0) { for (const item of other) use(item); }",
    "if (read().length > 0) { for (const item of read()) use(item); }",
    "if (read().items.length > 0) { for (const item of read().items) use(item); }",
    "if (lists[key()].length > 0) { for (const item of lists[key()]) use(item); }",
  ],
  invalid: [
    { code: "if (list.length > 0) { for (const item of list) use(item); }", errors },
    { code: "if (list.length !== 0) for (const item of list) use(item);", errors },
    { code: "if (a.list.length > 0) { for (const item of a.list) use(item); }", errors },
    { code: "if (lists[key].length > 0) { for (const item of lists[key]) use(item); }", errors },
    { code: "if (lists[i+1].length > 0) { for (const item of lists[i+1]) use(item); }", errors },
  ],
});
