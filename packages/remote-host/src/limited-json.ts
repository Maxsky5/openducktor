import type { JSONType } from "zod";

export const MAX_NEGOTIATION_BYTES = 64 * 1024;
export class NegotiationBodyTooLarge extends Error {}
export class NegotiationReadError extends Error {}

export const readLimitedJson = async (request: Request | Response): Promise<JSONType> => {
  if (Number(request.headers.get("content-length")) > MAX_NEGOTIATION_BYTES) {
    await request.body?.cancel();
    throw new NegotiationBodyTooLarge();
  }
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim()?.toLowerCase() !== "application/json"
  ) {
    await request.body?.cancel();
    throw new Error("Use application/json for remote requests.");
  }
  if (!request.body) throw new SyntaxError("The connection hello is empty.");
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_NEGOTIATION_BYTES);
  let size = 0;
  try {
    while (true) {
      const next = await reader.read().catch((cause: unknown) => {
        throw new NegotiationReadError("The connection closed while reading JSON.", { cause });
      });
      if (next.done) break;
      if (next.value.byteLength > MAX_NEGOTIATION_BYTES - size) {
        await reader.cancel();
        throw new NegotiationBodyTooLarge();
      }
      bytes.set(next.value, size);
      size += next.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
};
