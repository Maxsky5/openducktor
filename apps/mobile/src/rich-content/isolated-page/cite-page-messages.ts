/**
 * Messages of the Cite page, `page-src/cite-text.ts`. The page shows the citation text of a reply
 * or a plan as plain text, and the user selects a passage with the native touch handles of the
 * WebView. The page sends each selection change as offsets in that text. This module has no React
 * Native import, so the page bundles it.
 */
import { z } from "zod";
import { definePageChannel } from "./page-channel";

/** The longest citation text that the page shows: a long reply or plan. */
export const MAX_CITE_TEXT_LENGTH = 2_000_000;

const colorSchema = z
  .string()
  .regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i, "Use a #rrggbb or #rrggbbaa color.");
const offsetSchema = z.number().int().nonnegative().max(MAX_CITE_TEXT_LENGTH);

const citePageInboundSchema = z.strictObject({
  type: z.literal("cite_show"),
  text: z.string().max(MAX_CITE_TEXT_LENGTH),
  colors: z.strictObject({ text: colorSchema, selection: colorSchema }),
  /** The text size and line height at the default text size, in points. */
  fontSize: z.number().min(8).max(40),
  lineHeight: z.number().min(8).max(60),
  /** The system font scale, so the page text follows the system text size. */
  fontScale: z.number().min(0.5).max(4),
});
export type CitePageInbound = z.infer<typeof citePageInboundSchema>;

const citePageOutboundSchema = z.discriminatedUnion("type", [
  /** The selection changed. `start` equals `end` when nothing is selected. */
  z
    .strictObject({ type: z.literal("cite_selection"), start: offsetSchema, end: offsetSchema })
    .refine((selection) => selection.end >= selection.start, "A selection ends before it starts."),
  z.strictObject({ type: z.literal("cite_error"), message: z.string().min(1).max(4_000) }),
]);
export type CitePageOutbound = z.infer<typeof citePageOutboundSchema>;

export const CITE_PAGE_CHANNEL = definePageChannel(citePageInboundSchema, citePageOutboundSchema);
