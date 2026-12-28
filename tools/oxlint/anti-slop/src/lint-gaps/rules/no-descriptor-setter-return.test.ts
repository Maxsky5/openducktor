import { testRule } from "../../test-support/rule-tester.ts";

import { noDescriptorSetterReturnRule } from "./no-descriptor-setter-return.ts";

const errors = [{ messageId: "setterReturn" }];

testRule("lint-gaps/no-descriptor-setter-return", noDescriptorSetterReturnRule, {
  valid: [
    "Object.defineProperty(o, 'a', { set(v) { return; } });",
    "Object.defineProperty(o, 'a', { set(v) { const read = () => { return v; }; read(); } });",
    "Object.defineProperty(o, 'a', { get() { return 1; } });",
    "const config = { set(v) { return v; } };",
    "Object.defineProperty(o, 'a', { [set]: (v) => v });",
  ],
  invalid: [
    { code: "Object.defineProperty(o, 'a', { set(v) { return v; } });", errors },
    { code: "Object.defineProperty(o, 'a', { set: function (v) { return v; } });", errors },
    { code: "Object.defineProperty(o, 'a', { set: (v) => v });", errors },
    { code: "Object.defineProperty(o, 'a', { 'set': (v) => v });", errors },
    { code: "Object.defineProperty(o, 'a', { ['set']: (v) => v });", errors },
    { code: "Object.defineProperties(o, { a: { set(v) { return v; } } });", errors },
    { code: "Object.create(null, { a: { set(v) { return v; } } });", errors },
    { code: "Reflect.defineProperty(o, 'a', { set(v) { return v; } });", errors },
    { code: "Object.defineProperty?.(o, 'a', { set(v) { return v; } });", errors },
  ],
});
