import type { ESTree } from "@oxlint/plugins";

/** The name of a type reference, or null for a qualified name. */
export function typeReferenceName(type: ESTree.TSTypeReference): string | null {
	return type.typeName.type === "Identifier" ? type.typeName.name : null;
}

/** The name of a type reference without type arguments, which can name a plain alias. */
export function referencedAliasName(type: ESTree.TSType): string | null {
	return type.type === "TSTypeReference" && !type.typeArguments?.params.length
		? typeReferenceName(type)
		: null;
}

export function isConstAssertion(node: ESTree.TSAsExpression | ESTree.TSTypeAssertion): boolean {
	const { typeAnnotation } = node;
	return typeAnnotation.type === "TSTypeReference" && typeReferenceName(typeAnnotation) === "const";
}
