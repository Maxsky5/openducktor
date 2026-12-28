import type { ESTree, Scope, SourceCode, Variable } from "@oxlint/plugins";

/** The variable that an identifier names, from its own scope outward. */
export function resolveVariable(
	sourceCode: SourceCode,
	identifier: ESTree.IdentifierReference,
): Variable | null {
	let scope: Scope | null = sourceCode.getScope(identifier);
	while (scope !== null) {
		const variable = scope.set.get(identifier.name);
		if (variable !== undefined) return variable;
		scope = scope.upper;
	}
	return null;
}

/** Reports whether a name has no declaration, so it resolves to the runtime environment. */
export function isImplicitGlobal(
	sourceCode: SourceCode,
	identifier: ESTree.IdentifierReference,
): boolean {
	const variable = resolveVariable(sourceCode, identifier);
	return variable === null || variable.defs.length === 0;
}
