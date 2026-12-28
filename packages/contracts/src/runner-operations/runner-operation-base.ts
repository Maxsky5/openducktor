import { z } from "zod";
import type { HostCommandInputRecord } from "../host-command-contracts";
import { hostErrorResponseSchema, type HostErrorResponse } from "../host-invoke-failure-schemas";

/**
 * A runner operation is a request of the server to a runner, and a server request is a request of
 * a runner to the server. Both go as `invoke` requests on the runner link, with the operation name
 * as `command`. Each one has a strict input schema, which the receiving end checks, and a result
 * schema, which the calling end reads with `readWire`.
 */
export type RunnerLinkOperationSchema = {
  input: z.ZodType<HostCommandInputRecord>;
  result: z.ZodType;
  /**
   * The events of a running call, such as progress steps. When the caller asks for events, the
   * receiving end sends each event in an `operation_event` frame before the answer, and the
   * calling end reads it with `readWire`.
   */
  event?: z.ZodType;
  /** True when the caller can cancel the operation, which then gets an abort signal. */
  cancellable?: true;
  /** A lost reply of a read leaves no change pending. An operation without the mark is a write. */
  access?: "read";
};

/**
 * A value that a caller can give with readonly arrays and fields in its first levels. The link
 * sends it as JSON.
 */
export type ReadonlyInput<Value, Depth extends unknown[] = []> = Depth["length"] extends 4
  ? Value
  : Value extends object
    ? { readonly [Key in keyof Value]: ReadonlyInput<Value[Key], [...Depth, unknown]> }
    : Value;

/** The empty input of an operation that takes no value. */
export const emptyOperationInputSchema = z.strictObject({});

/** The result of an operation that returns no value. */
export const voidOperationResultSchema = z.null();

/**
 * The error response of a failure that an operation returns in its result. The registry type names
 * this interface instead of the whole response, so it stays short enough to declare.
 */
export interface OperationFailureResponse extends HostErrorResponse {}

export const operationFailureResponseSchema: z.ZodType<OperationFailureResponse> =
  hostErrorResponseSchema;

/** A read whose failure the server raises later, as JSON: its value, or its error response. */
type ReadOutcomeJson<Value, Error> = { ok: true; value: Value } | { ok: false; error: Error };

/**
 * A read whose failure the server raises later, at the step that needs the value. The error is the
 * error response of the runner link. The declared type keeps the type of the registry short.
 */
export const readOutcomeSchema = <Value extends z.ZodType>(value: Value) =>
  // SAFETY: the union reads `{ ok: true, value }` with `value` and `{ ok: false, error }` with the
  // error response schema, so its output and input are these outcome types.
  z.discriminatedUnion("ok", [
    z.strictObject({ ok: z.literal(true), value }),
    z.strictObject({ ok: z.literal(false), error: operationFailureResponseSchema }),
  ]) as z.ZodType<
    ReadOutcomeJson<z.output<Value>, OperationFailureResponse>,
    ReadOutcomeJson<z.input<Value>, OperationFailureResponse>
  >;
