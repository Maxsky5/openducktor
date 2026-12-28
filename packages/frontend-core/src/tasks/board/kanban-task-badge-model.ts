/** The task priorities, from P0 to P4. */
export const PRIORITY_LEVELS = [0, 1, 2, 3, 4] as const;

export type PriorityLevel = (typeof PRIORITY_LEVELS)[number];

/** The one label table of the priorities. Its words match the MCP task tools. */
export const PRIORITY_LABELS = {
  0: { label: "P0", hint: "Critical" },
  1: { label: "P1", hint: "High" },
  2: { label: "P2", hint: "Normal" },
  3: { label: "P3", hint: "Low" },
  4: { label: "P4", hint: "Very low" },
} satisfies Record<PriorityLevel, { label: string; hint: string }>;

/** An unknown priority shows as P4. */
export const toPriorityLevel = (priority: number): PriorityLevel => PRIORITY_LEVELS[priority] ?? 4;

export const getPriorityLabel = (priority: number): (typeof PRIORITY_LABELS)[PriorityLevel] =>
  PRIORITY_LABELS[toPriorityLevel(priority)];
