import { testRule } from "../test-support/rule-tester.ts";

import { noRuntimeTypeofRule } from "./no-runtime-typeof.ts";

const error = { messageId: "runtimeTypeof" };

testRule("anti-slop/no-runtime-typeof", noRuntimeTypeofRule, {
	valid: ["const value = input;"],
	invalid: [
		{ code: 'if (typeof input === "string") use(input);', errors: [error] },
		{
			code: 'function isString(value: unknown): value is string { return typeof value === "string"; }',
			errors: [error],
		},
	],
}, { extension: "ts" });
