import { defineRule } from "@oxlint/plugins";

import type { ESTree, Reference, Variable } from "@oxlint/plugins";

const updatesWithoutRead = ({ identifier }: Reference): boolean => {
  const update = identifier.parent;
  if (update.type === "AssignmentExpression") {
    return update.left === identifier && update.parent.type === "ExpressionStatement";
  }
  return update.type === "UpdateExpression" && update.parent.type === "ExpressionStatement";
};

const isCompoundAssignmentFromClosure = (
  { identifier, from }: Reference,
  variable: Variable,
): boolean =>
  identifier.parent.type === "AssignmentExpression" &&
  identifier.parent.operator !== "=" &&
  from.variableScope !== variable.scope.variableScope;

const isExported = (declaration: ESTree.Node): boolean =>
  declaration.parent?.type === "ExportNamedDeclaration";

/** Extends `no-unused-vars` to a variable that a nested function only adds to. */
export const noUnreadAccumulatorsRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow variables that closures update and no code reads." },
    messages: {
      unread: "'{{name}}' is updated but never read. Remove it, or read its value.",
    },
  },
  create(context) {
    return {
      VariableDeclaration(node) {
        if (isExported(node)) return;
        for (const variable of context.sourceCode.getDeclaredVariables(node)) {
          if (variable.name.startsWith("_")) continue;
          const updates = variable.references.filter(({ init }) => init !== true);
          if (
            updates.every(updatesWithoutRead) &&
            updates.some((update) => isCompoundAssignmentFromClosure(update, variable))
          ) {
            const [identifier] = variable.identifiers;
            context.report({
              node: identifier ?? node,
              messageId: "unread",
              data: { name: variable.name },
            });
          }
        }
      },
    };
  },
});
