import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

const propertyNamed = (object: ESTree.Node | undefined, name: string): ESTree.Node | undefined => {
  if (object?.type !== "ObjectExpression") return undefined;
  for (const property of object.properties) {
    if (
      property.type === "Property" &&
      ((!property.computed && property.key.type === "Identifier" && property.key.name === name) ||
        (property.key.type === "Literal" && property.key.value === name))
    ) {
      return property.value;
    }
  }
  return undefined;
};

const propertyValues = (object: ESTree.Node | undefined): ESTree.Node[] =>
  object?.type === "ObjectExpression"
    ? object.properties.flatMap((property) =>
        property.type === "Property" ? [property.value] : [],
      )
    : [];

/** Returns the property descriptors that a call passes to a method of `Object` or `Reflect`. */
const descriptorsOf = ({ callee, arguments: args }: ESTree.CallExpression): ESTree.Node[] => {
  if (
    callee.type !== "MemberExpression" ||
    callee.computed ||
    callee.object.type !== "Identifier" ||
    callee.property.type !== "Identifier"
  ) {
    return [];
  }
  switch (`${callee.object.name}.${callee.property.name}`) {
    case "Object.defineProperty":
    case "Reflect.defineProperty":
      return args[2] === undefined ? [] : [args[2]];
    case "Object.defineProperties":
    case "Object.create":
      return propertyValues(args[1]);
    default:
      return [];
  }
};

const enclosingFunction = (node: ESTree.Node): ESTree.Node | null => {
  let current = node.parent;
  while (
    current !== null &&
    current.type !== "FunctionExpression" &&
    current.type !== "FunctionDeclaration" &&
    current.type !== "ArrowFunctionExpression"
  ) {
    current = current.parent;
  }
  return current;
};

/** Extends `no-setter-return` to the setters of property descriptors. */
export const noDescriptorSetterReturnRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow a returned value in the setter of a property descriptor." },
    messages: {
      setterReturn: "A setter cannot return a value. Remove the returned value.",
    },
  },
  create(context) {
    const setters = new Set<ESTree.Node>();
    return {
      CallExpression(node) {
        for (const descriptor of descriptorsOf(node)) {
          const setter = propertyNamed(descriptor, "set");
          if (setter === undefined) continue;
          setters.add(setter);
          if (setter.type === "ArrowFunctionExpression" && setter.body.type !== "BlockStatement") {
            context.report({ node: setter.body, messageId: "setterReturn" });
          }
        }
      },
      ReturnStatement(node) {
        if (node.argument === null) return;
        const owner = enclosingFunction(node);
        if (owner !== null && setters.has(owner)) {
          context.report({ node, messageId: "setterReturn" });
        }
      },
    };
  },
});
