import type { ESTree } from "@oxlint/plugins";

/** Reports whether a node is a `StyleSheet.create(...)` call. */
export const isStyleSheetCreate = (node: ESTree.Node): node is ESTree.CallExpression =>
  node.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  !node.callee.computed &&
  node.callee.object.type === "Identifier" &&
  node.callee.object.name === "StyleSheet" &&
  node.callee.property.type === "Identifier" &&
  node.callee.property.name === "create";
