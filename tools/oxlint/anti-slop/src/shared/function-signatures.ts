import type { ESTree } from "@oxlint/plugins";

export type FunctionSignature =
	| ESTree.ArrowFunctionExpression
	| ESTree.Function
	| ESTree.TSCallSignatureDeclaration
	| ESTree.TSConstructSignatureDeclaration
	| ESTree.TSConstructorType
	| ESTree.TSFunctionType
	| ESTree.TSMethodSignature;

export function parameterAnnotation(
	parameter: ESTree.ParamPattern,
): ESTree.TSTypeAnnotation | null | undefined {
	if (parameter.type === "TSParameterProperty") {
		return parameterAnnotation(parameter.parameter);
	}
	if (parameter.type === "RestElement") {
		return parameter.typeAnnotation ?? parameterAnnotation(parameter.argument);
	}
	if (parameter.type === "AssignmentPattern") {
		return parameter.typeAnnotation ?? parameter.left.typeAnnotation;
	}
	return parameter.typeAnnotation;
}

/** The name of a parameter, or the source text of a destructured one without its broad type. */
export function parameterName(parameter: ESTree.ParamPattern, sourceText: string): string {
	if (parameter.type === "TSParameterProperty") {
		return parameterName(parameter.parameter, sourceText);
	}
	if (parameter.type === "AssignmentPattern") {
		return parameterName(parameter.left, sourceText);
	}
	if (parameter.type === "RestElement") {
		return parameterName(parameter.argument, sourceText);
	}
	return parameter.type === "Identifier"
		? parameter.name
		: sourceText.replace(/\s*:\s*(?:object|unknown)\s*$/u, "");
}

/** A visitor that runs one check on every function and function type. */
export const visitFunctionSignatures = (check: (node: FunctionSignature) => void) => ({
	ArrowFunctionExpression: check,
	FunctionDeclaration: check,
	FunctionExpression: check,
	TSCallSignatureDeclaration: check,
	TSConstructSignatureDeclaration: check,
	TSConstructorType: check,
	TSDeclareFunction: check,
	TSEmptyBodyFunctionExpression: check,
	TSFunctionType: check,
	TSMethodSignature: check,
});
