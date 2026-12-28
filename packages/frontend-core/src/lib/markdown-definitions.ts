import type { Definition, Nodes, Root } from "mdast";

/** The link definitions of a Markdown tree by identifier. */
export const readDefinitions = (root: Root): Map<string, Definition> => {
  const definitions = new Map<string, Definition>();
  const visit = (node: Nodes): void => {
    if (node.type === "definition") {
      // The first definition of an identifier wins, as in CommonMark.
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node);
    } else if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(root);
  return definitions;
};
