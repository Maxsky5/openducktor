import { testRule } from "../../test-support/rule-tester.ts";

import { noUnreadAccumulatorsRule } from "./no-unread-accumulators.ts";

const error = { messageId: "unread", data: { name: "total" } };

testRule("lint-gaps/no-unread-accumulators", noUnreadAccumulatorsRule, {
  valid: [
    "let total = 0; export function add() { total += 1; } export const read = () => total;",
    "export function make() { let total = 0; return () => (total += 1); }",
    "export let total = 0; export function add() { total += 1; }",
    "let _total = 0; export function add() { _total += 1; }",
    { name: "a case that no-unused-vars reports", code: "function f() { let total = 0; total += 1; }" },
  ],
  invalid: [
    { code: "let total = 0; export function add() { total += 1; }", errors: [error] },
    {
      code: "export function make() { let total = 0; return () => { total += 1; }; }",
      errors: [error],
    },
  ],
});
