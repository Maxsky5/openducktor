import { testRule } from "../test-support/rule-tester.ts";

import { noWidenThenAssertRule } from "./no-widen-then-assert.ts";

const error = { messageId: "widenThenAssert" };

testRule("anti-slop/no-widen-then-assert", noWidenThenAssertRule, {
	valid: [
		"const source = { id: 'first' }; const widened: unknown = source;",
		"declare const input: unknown; const parsed = input as { readonly id: string };",
		"const source = { id: 'outer' }; const widened: unknown = source; function parse(widened: unknown) { return widened as { readonly id: string }; }",
	],
	invalid: [
		{
			code: "const source = { id: 'second' }; const widened: unknown = source; const parsed = widened as { readonly id: string };",
			errors: [error],
		},
		{
			code: "const source = { id: 'second' }; const widened = ((source as unknown)); const parsed = (widened) as ({ readonly id: string });",
			errors: [error],
		},
	],
}, { extension: "ts" });
