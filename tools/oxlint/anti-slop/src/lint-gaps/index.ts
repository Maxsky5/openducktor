import { eslintCompatPlugin } from "@oxlint/plugins";

import { noDescriptorSetterReturnRule } from "./rules/no-descriptor-setter-return.ts";
import { noLengthCheckBeforeLoopRule } from "./rules/no-length-check-before-loop.ts";
import { noUnreadAccumulatorsRule } from "./rules/no-unread-accumulators.ts";

/**
 * Reports that oxlint 1.98 gave and that the built-in rules of Bun 1.5.0 miss.
 * Remove a rule when `bun lint` reports the invalid cases of its test without this plugin.
 */
const lintGapsPlugin = eslintCompatPlugin({
  meta: { name: "lint-gaps" },
  rules: {
    "no-descriptor-setter-return": noDescriptorSetterReturnRule,
    "no-length-check-before-loop": noLengthCheckBeforeLoopRule,
    "no-unread-accumulators": noUnreadAccumulatorsRule,
  },
});

export default lintGapsPlugin;
