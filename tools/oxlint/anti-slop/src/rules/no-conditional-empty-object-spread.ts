import { defineRule } from "@oxlint/plugins";
import type { ESTree, SourceCode } from "@oxlint/plugins";

import { isImplicitGlobal } from "../shared/scope.ts";

function isEmptyObjectExpression(node: ESTree.Expression): boolean {
  return node.type === "ObjectExpression" && node.properties.length === 0;
}

function isGlobalUndefined(sourceCode: SourceCode, node: ESTree.Expression): boolean {
  return (
    node.type === "Identifier" && node.name === "undefined" && isImplicitGlobal(sourceCode, node)
  );
}

function isOmissionExpression(sourceCode: SourceCode, node: ESTree.Expression): boolean {
  return isEmptyObjectExpression(node) || isGlobalUndefined(sourceCode, node);
}

function isConditionalOmissionSpread(sourceCode: SourceCode, node: ESTree.Expression): boolean {
  return (
    node.type === "ConditionalExpression" &&
    (isOmissionExpression(sourceCode, node.consequent) ||
      isOmissionExpression(sourceCode, node.alternate))
  );
}

/** Ban conditional no-op object spreads without changing their omission semantics. */
export const noConditionalEmptyObjectSpreadRule = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow object spreads that conditionally spread an empty object or undefined to omit fields.",
    },
    messages: {
      avoid:
        "This conditional spread hides property omission behind an empty object or undefined. Build the object in separate statements and add the property only when present.",
    },
  },
  createOnce(context) {
    return {
      SpreadElement(node) {
        if (node.parent.type !== "ObjectExpression") return;

        if (isConditionalOmissionSpread(context.sourceCode, node.argument)) {
          context.report({ node, messageId: "avoid" });
        }
      },
    };
  },
});
