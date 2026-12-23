import { testRule } from "../test-support/rule-tester.ts";

import { noUnknownTypeAliasesRule } from "./no-unknown-type-aliases.ts";

const error = { messageId: "unknownAlias" };

testRule("anti-slop/no-unknown-type-aliases", noUnknownTypeAliasesRule, {
	valid: [
		"type User = { readonly id: string };",
		"type Alias = string; type UserId = Alias;",
	],
	invalid: [
		{ code: "type Alias = unknown;", errors: [error] },
		{ code: "type Current = unknown;", errors: [error] },
		{ code: "type UnknownValue = unknown; type Alias = UnknownValue;", errors: [error, error] },
	],
}, { extension: "ts" });
