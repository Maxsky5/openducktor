/**
 * The root of a live session: its topmost reported ancestor. A subagent whose parent is not
 * reported is its own root, so real runtime activity is reported instead of dropped. A parent
 * cycle ends the walk at the last new session.
 *
 * The host and every client use this rule, so a subagent's question or fault counts for the same
 * conversation everywhere. `parentKeyOf` returns the key of the reported parent, or null.
 */
export const liveSessionRootKey = (
  key: string,
  parentKeyOf: (key: string) => string | null,
): string => {
  let root = key;
  const visited = new Set([key]);
  for (;;) {
    const parent = parentKeyOf(root);
    if (parent === null || visited.has(parent)) return root;
    visited.add(parent);
    root = parent;
  }
};
