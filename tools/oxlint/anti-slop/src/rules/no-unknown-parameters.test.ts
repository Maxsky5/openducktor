import { testRule } from "../test-support/rule-tester.ts";

import { noUnknownParametersRule } from "./no-unknown-parameters.ts";

const error = (parameter: string) => ({ messageId: "unknownParameter", data: { parameter } });

testRule("anti-slop/no-unknown-parameters", noUnknownParametersRule, {
	valid: [
		"function parse(value: string): void {}",
		"class ParseError extends Error { constructor(message: string, readonly cause: unknown) { super(message); } }",
	],
	invalid: [
		{ code: "function parse(value: unknown): void {}", errors: [error("value")] },
		{ code: "const parse = (value: unknown = null) => value;", errors: [error("value")] },
		{ code: "const parse = ({ id }: unknown) => id;", errors: [error("{ id }")] },
		{ code: "type Parse = (value: unknown) => void;", errors: [error("value")] },
	],
}, { extension: "ts" });
