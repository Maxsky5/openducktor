import { testRule } from "../../test-support/rule-tester.ts";

import { noServiceConstructorImportsRule } from "./no-service-constructor-imports.ts";

testRule(
	"anti-slop-effect/no-service-constructor-imports",
	noServiceConstructorImportsRule,
	{
		valid: [
			{
				filename: "src/issue-service.test.ts",
				code: 'import { makeIssueService } from "./issue-service.ts";',
			},
			{
				filename: "src/issue-service.spec.tsx",
				code: 'import { makeIssueService } from "../issue-service.ts";',
			},
			{
				filename: "src/runtime.ts",
				code: 'import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";',
			},
			{
				filename: "src/runtime.ts",
				code: 'import { issueServiceLayer } from "./issue-service.ts";\nWorkspaceName.make("name");',
			},
			{
				filename: "src/runtime.ts",
				code: 'import { makeissueService } from "./issue-service.ts";',
			},
		],
		invalid: [
			{
				filename: "src/runtime.ts",
				code: 'import { makeIssueService } from "./issue-service.ts";',
				errors: [
					{
						messageId: "serviceConstructorImport",
						data: { name: "makeIssueService" },
					},
				],
			},
			{
				filename: "src/runtime.ts",
				code: 'import { makeIssueService as createIssueService } from "../issue-service.ts";',
				errors: [
					{
						messageId: "serviceConstructorImport",
						data: { name: "makeIssueService" },
					},
				],
			},
		],
	},
);
