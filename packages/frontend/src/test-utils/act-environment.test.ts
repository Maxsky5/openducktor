import { expect, test } from "bun:test";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

test("a test that leaves the act environment off", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

test("the next test starts with the act environment on", () => {
  expect(globalThis.IS_REACT_ACT_ENVIRONMENT).toBe(true);
});
