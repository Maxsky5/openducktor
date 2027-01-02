/** "A", "A and B", or "A, B, and C". Hermes on mobile has no `Intl.ListFormat`. */
export const listLabels = (labels: readonly string[]): string =>
  labels.length < 3
    ? labels.join(" and ")
    : `${labels.slice(0, -1).join(", ")}, and ${labels.at(-1)}`;
