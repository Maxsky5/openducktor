import { testRule } from "../test-support/rule-tester.ts";

import { noChainedTypeAssertionsRule } from "./no-chained-type-assertions.ts";

const error = { messageId: "chained" };

testRule("anti-slop/no-chained-type-assertions", noChainedTypeAssertionsRule, {
	valid: ["const user = input as User;", "const names = (['a'] as const) as const;"],
	invalid: [
		{ code: "const user = input as unknown as User;", errors: [error] },
		{ code: "const user = (input as unknown) as User;", errors: [error] },
		{ code: "const user = ((<unknown>input)) as User;", errors: [error] },
	],
}, { extension: "ts" });
