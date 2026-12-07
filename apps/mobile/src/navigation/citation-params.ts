/**
 * The citation route params of a task document or artifact screen. The router decodes `%` escapes
 * in param values, so a raw chat owner key or quote would not come back unchanged. The route
 * carries each value as base64url text. This module has no React Native import, so tests run it
 * under Bun.
 */
import type { ChatCitationSelector } from "@openducktor/frontend-core/citations/chat-citations";
import { z } from "zod";
import { decodeBase64, encodeBase64 } from "@/rich-content/isolated-page/terminal-bytes";

/** What a task document or artifact screen does with citations. */
export type CitationRouteParams = {
  /** The owner key of the chat that takes the passages that the user cites here, or null. */
  readonly citeTo: string | null;
  /** A cited passage that the screen marks, or null. */
  readonly mark: ChatCitationSelector | null;
  /**
   * The artifact ID of a cited free artifact, or null. The host can give a deleted code to a new
   * artifact, so the artifact screen opens only the artifact that has this ID.
   */
  readonly artifactId: string | null;
};

/** The raw citation params of a route. */
export type RawCitationRouteParams = {
  citeTo?: string | undefined;
  mark?: string | undefined;
  artifactId?: string | undefined;
};

const selectorSchema = z.strictObject({
  quote: z.string().min(1),
  occurrence: z.number().int().nonnegative(),
});

const encodeParam = (value: string): string =>
  encodeBase64(new TextEncoder().encode(value))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** The text of a citation route param, or null when the route has none or a broken one. */
const decodeParam = (param: string | undefined): string | null => {
  if (!param) return null;
  const base64 = param.replaceAll("-", "+").replaceAll("_", "/");
  try {
    const bytes = decodeBase64(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};

const decodeMark = (param: string | undefined): ChatCitationSelector | null => {
  const mark = decodeParam(param);
  if (mark === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(mark);
  } catch {
    return null;
  }
  const parsed = selectorSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
};

/** The citation values of a link to a task document or artifact screen. */
export type CitationLink = {
  readonly [Key in keyof CitationRouteParams]?: CitationRouteParams[Key] | undefined;
};

/** The route params of the citation values that are set. */
export const toCitationRouteParams = ({
  citeTo,
  mark,
  artifactId,
}: CitationLink): RawCitationRouteParams => {
  const params: RawCitationRouteParams = {};
  if (citeTo) params.citeTo = encodeParam(citeTo);
  if (mark) params.mark = encodeParam(JSON.stringify(mark));
  if (artifactId) params.artifactId = encodeParam(artifactId);
  return params;
};

/** The citation values of the route params. A missing or broken param gives null. */
export const readCitationRouteParams = (params: RawCitationRouteParams): CitationRouteParams => ({
  citeTo: decodeParam(params.citeTo),
  mark: decodeMark(params.mark),
  artifactId: decodeParam(params.artifactId),
});
