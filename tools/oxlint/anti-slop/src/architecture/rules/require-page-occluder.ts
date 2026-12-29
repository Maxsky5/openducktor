import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { descendants } from "../../shared/ast.ts";

const OCCLUDER_ATTRIBUTE = "data-page-occluder";

/** True when a JSX subtree sets `data-page-occluder` on one of its elements. */
const marksOccluder = (node: ESTree.Node): boolean =>
	descendants(node).some(
		(child) =>
			child.type === "JSXAttribute" &&
			child.name.type === "JSXIdentifier" &&
			child.name.name === OCCLUDER_ATTRIBUTE,
	);

const portalElementName = (name: ESTree.JSXElementName): string | null => {
	if (name.type === "JSXIdentifier") return name.name;
	if (name.type === "JSXMemberExpression") return name.property.name;
	return null;
};

/**
 * Requires `data-page-occluder` in each portal of host DOM. A native browser page draws above all
 * host DOM, so the browser layer hides the page only under the overlays that carry the mark.
 */
export const requirePageOccluderRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description: "Require `data-page-occluder` on the content of each portal.",
		},
		messages: {
			missingOccluder:
				"Mark the portal content with `data-page-occluder`. A native browser page draws above all host DOM and hides an unmarked overlay. Disable this rule with a reason only for content that is not an overlay.",
		},
	},
	createOnce(context) {
		return {
			CallExpression(node) {
				if (node.callee.type !== "Identifier" || node.callee.name !== "createPortal") return;
				const content = node.arguments[0];
				if (content === undefined || marksOccluder(content)) return;
				context.report({ node, messageId: "missingOccluder" });
			},
			JSXElement(node) {
				const name = portalElementName(node.openingElement.name);
				if (name === null || !name.endsWith("Portal") || node.children.length === 0) return;
				if (node.children.some(marksOccluder)) return;
				context.report({ node, messageId: "missingOccluder" });
			},
		};
	},
});
