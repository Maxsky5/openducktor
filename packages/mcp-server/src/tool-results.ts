import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  OdtBrowserToolResult,
  ReadTaskArtifactsResult,
  ReadTaskArtifactsOutput,
  OdtToolErrorCode,
  OdtToolErrorIssue,
  OdtToolErrorPayload,
  SubagentModelPage,
  SubagentModelSearch,
} from "@openducktor/contracts";
import {
  fitsModelToolResponse,
  isSubagentModelTool,
  odtStructuredToolResult,
  readTaskAssetsResultSchema,
  taskAssetMediaTypeSchema,
} from "@openducktor/contracts";
import { z, type JSONType } from "zod";

export type ToolResult = CallToolResult;
export type McpToolPayload = JSONType;

export const mcpToolPayloadSchema = z.json();
const structuredToolPayloadSchema = z.record(z.string(), mcpToolPayloadSchema);

export function withModelSearchNext(
  { query, cursor }: SubagentModelSearch,
  page: SubagentModelPage,
): SubagentModelPage {
  if (!query || cursor || page.problem || page.remaining || page.nextCursor) return page;
  const term = query.toLowerCase();
  const exact = page.models.filter(
    (model) => model.modelId.toLowerCase() === term || model.modelName.toLowerCase() === term,
  );
  if (page.models.length && exact.length !== 1) return page;
  const next = exact.length
    ? "Use the exact match with odt_start_subagent. Choose one effort or null for []. Skip further searches."
    : "No match in this scope. Report the model as unavailable. Do not retry or launch.";
  const guided = { ...page, next };
  return fitsModelToolResponse(odtStructuredToolResult(guided)) ? guided : page;
}

export type OdtToolErrorDetails = NonNullable<OdtToolErrorPayload["error"]["details"]>;

export type OdtToolErrorInput = {
  readonly code: OdtToolErrorCode;
  readonly message: string;
  readonly details?: OdtToolErrorDetails | undefined;
  readonly issues?: OdtToolErrorIssue[] | undefined;
};

export class OdtToolError extends Error {
  readonly code: OdtToolErrorCode;
  readonly details: OdtToolErrorDetails | undefined;
  readonly issues: OdtToolErrorIssue[] | undefined;

  constructor({ code, message, details, issues }: OdtToolErrorInput, options?: ErrorOptions) {
    super(message, options);
    this.name = "OdtToolError";
    this.code = code;
    this.details = details;
    this.issues = issues;
  }
}

const errorTextSchema = z.string();
const issuePathEntrySchema = z.union([z.string(), z.number()]);

export const toErrorMessage = (cause: unknown): string => {
  if (cause instanceof Error && cause.message.trim().length > 0) {
    return cause.message;
  }
  const text = errorTextSchema.safeParse(cause);
  if (text.success && text.data.trim().length > 0) {
    return text.data.trim();
  }
  return "Unknown error";
};

const isStructuredToolPayload = (
  payload: McpToolPayload,
): payload is Record<string, McpToolPayload> =>
  structuredToolPayloadSchema.safeParse(payload).success;

export const summarizeIssue = (issue: {
  path: readonly PropertyKey[];
  message: string;
  code?: string;
}): OdtToolErrorIssue => ({
  path: issue.path.flatMap((entry) => {
    const parsed = issuePathEntrySchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  }),
  message: issue.message,
  code: issue.code ?? "invalid_input",
});

const readZodIssues = (cause: unknown): OdtToolErrorIssue[] | undefined => {
  if (!(cause instanceof z.ZodError)) {
    return undefined;
  }

  return cause.issues.map(summarizeIssue);
};

export const toToolResult = (payload: McpToolPayload): ToolResult =>
  isStructuredToolPayload(payload)
    ? odtStructuredToolResult(payload)
    : { content: [{ type: "text", text: JSON.stringify(payload) }] };

export const toTaskAssetsToolResult = (
  payload: z.output<typeof readTaskAssetsResultSchema>,
): ToolResult => {
  return {
    content: payload.assets.flatMap((asset) => [
      {
        type: "text" as const,
        text: `Task description asset ${asset.assetId} (${asset.mediaType}, ${asset.byteSize} bytes)`,
      },
      {
        type: "image" as const,
        data: asset.dataBase64,
        mimeType: asset.mediaType,
      },
    ]),
  };
};

const MAX_ARTIFACT_RESPONSE_BYTES = 10 * 1024 * 1024;

export const toTaskArtifactsToolResult = (
  payload: ReadTaskArtifactsResult,
  requestId: string | number = 0,
): ToolResult => {
  const artifacts = payload.artifacts.map(toArtifactResult);
  const result: ToolResult = odtStructuredToolResult({
    artifacts: artifacts.map(({ entry }) => entry),
  });
  result.content.push(...artifacts.flatMap(({ blocks }) => blocks));
  const serializedBytes =
    Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: requestId, result }), "utf8") + 1;
  if (serializedBytes >= MAX_ARTIFACT_RESPONSE_BYTES) {
    throw new OdtToolError({
      code: "ODT_TOOL_EXECUTION_ERROR",
      message:
        "The artifact response reaches the 10 MiB MCP response limit. Select fewer artifacts. If one artifact exceeds the limit, open it in the app.",
    });
  }
  return result;
};

export const toBrowserToolResult = (payload: OdtBrowserToolResult): ToolResult => ({
  content: payload.content.map((block) =>
    block.type === "text"
      ? { type: "text" as const, text: block.text }
      : { type: "image" as const, data: block.dataBase64, mimeType: block.mimeType },
  ),
});

const errorResult = (error: OdtToolErrorPayload["error"]): ToolResult => ({
  content: [
    { type: "text", text: JSON.stringify({ ok: false, error } satisfies OdtToolErrorPayload) },
  ],
  isError: true,
});

export const toToolError = (cause: unknown, toolName?: string): ToolResult => {
  const message = toErrorMessage(cause);
  const zodIssues = readZodIssues(cause);
  const issues = cause instanceof OdtToolError && cause.issues?.length ? cause.issues : zodIssues;
  const code =
    cause instanceof OdtToolError
      ? cause.code
      : zodIssues
        ? "ODT_TOOL_INPUT_INVALID"
        : "ODT_TOOL_EXECUTION_ERROR";
  const error: OdtToolErrorPayload["error"] = {
    code,
    message,
  };
  if (cause instanceof OdtToolError && cause.details) {
    error.details = cause.details;
  }
  if (issues) {
    error.issues = issues;
  }
  const result = errorResult(error);
  if (toolName && isSubagentModelTool(toolName) && !fitsModelToolResponse(result))
    return errorResult({
      code,
      message:
        toolName === "odt_list_subagent_models"
          ? "The search error exceeds 4096 bytes. Check the profile and repeat the search without a cursor."
          : "The launch error exceeds 4096 bytes. Check the exact model and profile. Retry a lost reply with the same request ID.",
    });
  return result;
};

type ArtifactResult = {
  entry: ReadTaskArtifactsOutput["artifacts"][number];
  blocks: ToolResult["content"];
};

const toArtifactResult = (
  payload: ReadTaskArtifactsResult["artifacts"][number],
): ArtifactResult => {
  const { dataBase64, ...metadata } = payload;
  const entry: ArtifactResult["entry"] = metadata;
  const { artifact } = metadata;
  const uri = `odt-artifact:///tasks/${encodeURIComponent(artifact.taskId)}/artifacts/${artifact.classification}/${encodeURIComponent(artifact.code)}?revision=${artifact.revision}`;
  const blocks: ToolResult["content"] = [];
  const resource = {
    type: "resource" as const,
    resource: { uri, mimeType: artifact.mediaType, blob: dataBase64 },
  };
  const mediaType = artifact.mediaType.toLowerCase();
  if (
    mediaType.startsWith("text/") ||
    mediaType === "application/json" ||
    mediaType === "image/svg+xml"
  ) {
    try {
      entry.content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        Buffer.from(dataBase64, "base64"),
      );
      if (mediaType === "image/svg+xml") blocks.push(resource);
    } catch {
      blocks.push({
        type: "text",
        text: `Cannot decode artifact ${artifact.code} as UTF-8. The blob resource has the original bytes. Download the artifact or decode it with the correct encoding.`,
      });
      blocks.push(resource);
    }
  } else if (taskAssetMediaTypeSchema.options.some((type) => type === mediaType)) {
    blocks.push({
      type: "image",
      mimeType: mediaType,
      data: dataBase64,
    });
  } else {
    blocks.push(resource);
  }
  return { entry, blocks };
};
