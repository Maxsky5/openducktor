// The action group of a task card of TaskCard.tsx, and the links to its saved sessions. The two
// change together, as getTaskFooter in packages/frontend-core gives them: the running session leads
// the card, and each other session is a link.
import { all, data } from "../../motion/dom";

/**
 * Puts the actions of `root` in the action group `target` of a card, and shows the links of the card
 * as getTaskFooter does: a link for each role in `saved`, without the role of the running session.
 */
export function fillActions(
  target: HTMLElement,
  root: HTMLElement,
  saved: ReadonlySet<string>,
): void {
  // The root of a template carries the state of the group, such as a split button that joins its
  // menu, or a session that waits for input, so the target takes its data attributes.
  for (const attribute of target.getAttributeNames()) {
    if (attribute.startsWith("data-") && !root.hasAttribute(attribute))
      target.removeAttribute(attribute);
  }
  for (const { name, value } of root.attributes) {
    if (name.startsWith("data-")) target.setAttribute(name, value);
  }
  target.replaceChildren(...root.childNodes);
  const running = runningRole(target);
  for (const link of linksOf(target)) {
    const role = data(link, "cardLink");
    link.hidden = !saved.has(role) || role === running;
  }
}

/** The role of the session that runs in the action group `actions`. */
function runningRole(actions: HTMLElement): string | undefined {
  return actions.querySelector<HTMLElement>("[data-card-session]")?.dataset.cardSession;
}

/** The links to the sessions of the card of `actions`. */
function linksOf(actions: HTMLElement): HTMLElement[] {
  const footer = actions.closest("[data-card-footer]");
  if (!footer) throw new Error("Scene card actions are outside a card footer.");
  return all(footer, "[data-card-link]");
}

/** The roles of the sessions of the card of `actions`: its links, and its running session. */
export function sessionRoles(actions: HTMLElement): ReadonlySet<string> {
  const roles = linksOf(actions)
    .filter((link) => !link.hidden)
    .map((link) => data(link, "cardLink"));
  const running = runningRole(actions);
  return new Set(running === undefined ? roles : [...roles, running]);
}
