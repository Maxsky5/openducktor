import type { WorkflowIcon } from "@openducktor/contracts";
import type { ReactElement } from "react";
import type { IconName } from "./icon-names";

export type ActionMenuItem<Id extends string = string> = {
  id: Id;
  title: string;
  leading?: ReactElement | undefined;
  accessibilityLabel?: string | undefined;
  icon?: IconName | undefined;
  /** A Workflow Role whose icon replaces `icon`, as on the desktop role actions. */
  role?: WorkflowIcon | undefined;
  destructive?: boolean | undefined;
  disabled?: boolean | undefined;
  /** A second line under the title, such as the date of a document. */
  detail?: string | undefined;
  /** True when `detail` is a path. A long path keeps both ends, so two paths stay apart. */
  detailIsPath?: boolean | undefined;
  /** Shows a check mark, for a choice menu. */
  checked?: boolean | undefined;
  /** True when the action sends a host command; it then follows the command gate. */
  command?: boolean | undefined;
  /**
   * The choices of a desktop submenu. A tap shows them in place of the items, in the same card.
   * `items` runs at that moment, so choices that name a time are current.
   */
  submenu?: { title: string; items: () => readonly ActionMenuItem<Id>[] } | undefined;
};

export const isActionMenuItemDisabled = (item: ActionMenuItem, commandsBlocked: boolean): boolean =>
  item.disabled === true || (item.command === true && commandsBlocked);
