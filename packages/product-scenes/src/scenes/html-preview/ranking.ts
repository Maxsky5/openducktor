// The ranking of the published page: the notes that match the search `sync`, the three weights of
// the score, and the order of the notes. The page and its scene read the same numbers, so the
// bars, the scores, and the order always agree. The notes are fictional.

/** The weights of the score, in the order of the formula. */
export const WEIGHTS = ["title", "body", "recent"] as const;
export type Weight = (typeof WEIGHTS)[number];
export type Weights = { title: number; body: number; recent: number };

export const WEIGHT_LABELS = {
  title: "Title match",
  body: "Body match",
  recent: "Recent edit",
} as const satisfies Record<Weight, string>;

/** The largest value of a slider. */
export const MAX_WEIGHT = 3;
/** The score at the end of the bar track. */
export const MAX_SCORE = 3.4;

/** The word that the visitor searches in the page. */
export const QUERY = "sync";

/** The weights that the page offers in one click. The page opens with the first ones. */
export const PRESETS = [
  { id: "current", label: "Current", weights: { title: 1, body: 1, recent: 1 } },
  { id: "title", label: "Title first", weights: { title: 3, body: 0.8, recent: 0.6 } },
  { id: "recent", label: "Recent first", weights: { title: 0.5, body: 0.3, recent: 3 } },
] as const satisfies readonly { id: string; label: string; weights: Weights }[];
export type PresetId = (typeof PRESETS)[number]["id"];

export function presetWeights(id: PresetId): Weights {
  const preset = PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(`The page has no preset ${id}.`);
  return preset.weights;
}

/** A note of the list: how well it matches the search in each part of the score, from 0 to 1. */
type Note = { id: string; name: string; edited: string; excerpt: string; match: Weights };

export const NOTES = [
  {
    id: "checklist",
    name: "Release checklist",
    edited: "yesterday",
    excerpt: "Run the full sync test, then tag the release.",
    match: { title: 0, body: 0.95, recent: 0.95 },
  },
  {
    id: "bugs",
    name: "Sync bugs to check",
    edited: "3 days ago",
    excerpt: "Tags drop after a sync between two devices.",
    match: { title: 0.5, body: 0.52, recent: 0.7 },
  },
  {
    id: "standup",
    name: "Standup notes",
    edited: "today",
    excerpt: "Blocked on the sync error in the beta.",
    match: { title: 0, body: 0.63, recent: 1 },
  },
  {
    id: "review",
    name: "Weekly review",
    edited: "last week",
    excerpt: "Moved the sync work to next week.",
    match: { title: 0, body: 0.94, recent: 0.45 },
  },
  {
    id: "how",
    name: "How sync works",
    edited: "5 weeks ago",
    excerpt: "Each device sends its edits in a sync.",
    match: { title: 0.95, body: 0.25, recent: 0.05 },
  },
  {
    id: "offline",
    name: "Offline mode ideas",
    edited: "last month",
    excerpt: "Queue the edits and sync them later.",
    match: { title: 0, body: 0.95, recent: 0.12 },
  },
] as const satisfies readonly Note[];
export type NoteId = (typeof NOTES)[number]["id"];

export function scoreOf(match: Weights, weights: Weights): number {
  return WEIGHTS.reduce((sum, weight) => sum + match[weight] * weights[weight], 0);
}

/** The ids of the notes, the best score first. */
export function orderOf(weights: Weights): NoteId[] {
  return NOTES.toSorted((a, b) => scoreOf(b.match, weights) - scoreOf(a.match, weights)).map(
    (note) => note.id,
  );
}

/** The weights at `progress` of a change, from 0 to 1. */
export function between(from: Weights, to: Weights, progress: number): Weights {
  const at = (weight: Weight): number => from[weight] + (to[weight] - from[weight]) * progress;
  return { title: at("title"), body: at("body"), recent: at("recent") };
}

/** A slider value, such as ×1.0. */
export const weightLabel = (value: number): string => `×${value.toFixed(1)}`;
/** The score at the end of a bar. */
export const scoreLabel = (value: number): string => value.toFixed(2);
