import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

const isRepeatable = (node: ESTree.Node): boolean => {
  if (node.type === "MemberExpression") {
    return isRepeatable(node.object) && (!node.computed || isRepeatable(node.property));
  }
  if (node.type === "BinaryExpression") return isRepeatable(node.left) && isRepeatable(node.right);
  return node.type === "Identifier" || node.type === "ThisExpression" || node.type === "Literal";
};

/** Returns the list of `list.length > 0` and `list.length !== 0`. */
const listWithLengthCheck = (test: ESTree.Expression): ESTree.Expression | null => {
  if (
    test.type !== "BinaryExpression" ||
    (test.operator !== ">" && test.operator !== "!==") ||
    test.right.type !== "Literal" ||
    test.right.value !== 0 ||
    test.left.type !== "MemberExpression" ||
    test.left.computed ||
    test.left.property.type !== "Identifier" ||
    test.left.property.name !== "length"
  ) {
    return null;
  }
  const list = test.left.object;
  return list.type === "Identifier" || (list.type === "MemberExpression" && isRepeatable(list))
    ? list
    : null;
};

const onlyStatement = (body: ESTree.Statement): ESTree.Statement | undefined => {
  if (body.type !== "BlockStatement") return body;
  return body.body.length === 1 ? body.body[0] : undefined;
};

/** Extends `unicorn/no-useless-length-check` to a check around a `for...of` loop. */
export const noLengthCheckBeforeLoopRule = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow a length check that only guards a `for...of` loop." },
    messages: {
      uselessCheck: "A `for...of` loop skips an empty list. Remove the length check.",
    },
  },
  create(context) {
    return {
      IfStatement(node) {
        if (node.alternate !== null) return;
        const list = listWithLengthCheck(node.test);
        const loop = onlyStatement(node.consequent);
        if (
          list !== null &&
          loop?.type === "ForOfStatement" &&
          context.sourceCode.getText(loop.right) === context.sourceCode.getText(list)
        ) {
          context.report({ node: node.test, messageId: "uselessCheck" });
        }
      },
    };
  },
});
