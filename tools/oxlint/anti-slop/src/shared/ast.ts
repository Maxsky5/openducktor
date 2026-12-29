import type { ESTree } from "@oxlint/plugins";

const isNode = (value: unknown): value is ESTree.Node =>
	value !== null && typeof value === "object" && "type" in value && typeof value.type === "string";

const childNodes = (node: ESTree.Node): ESTree.Node[] =>
	Object.entries(node).flatMap(([key, value]) => {
		if (key === "parent") return [];
		if (Array.isArray(value)) return value.filter(isNode);
		return isNode(value) ? [value] : [];
	});

/** The node and every node below it. */
export const descendants = (node: ESTree.Node): ESTree.Node[] => [
	node,
	...childNodes(node).flatMap(descendants),
];
