import type { TransferOwner, TransferModel } from "@openducktor/contracts";
import { streamReceiptSchema, type TransferItem } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { RunnerLinkPort } from "../../../ports/runner-port";
import type { RunnerStream } from "../../../ports/runner-stream-port";

export const relayTransferItem = (
  owner: TransferOwner,
  moveId: string,
  source: Pick<RunnerLinkPort, "exchange">,
  target: Pick<RunnerLinkPort, "exchange">,
  item: TransferItem,
  replacement?: TransferModel,
) =>
  Effect.gen(function* () {
    const receiver = Promise.withResolvers<RunnerStream>();
    const complete = Promise.withResolvers<void>();
    const resource = { ...owner, moveId, purpose: "runner_transfer" as const, item };
    const [read, written] = yield* Effect.all(
      [
        source.exchange(
          { ...resource, side: "source", direction: "read" },
          async (stream, signal) => {
            const out = await receiver.promise;
            signal.throwIfAborted();
            for (;;) {
              const chunk = await stream.read();
              if (!chunk) break;
              await out.write(chunk);
            }
            complete.resolve();
          },
        ),
        target.exchange(
          {
            ...resource,
            side: "target",
            direction: "write",
            item: item.kind === "native" && replacement ? { ...item, replacement } : item,
          },
          async (stream) => {
            receiver.resolve(stream);
            await complete.promise;
          },
        ),
      ],
      { concurrency: 2 },
    );
    const first = streamReceiptSchema.safeParse(read.result),
      second = streamReceiptSchema.safeParse(written.result);
    if (
      !first.success ||
      !second.success ||
      first.data.size !== second.data.size ||
      first.data.digest !== second.data.digest
    )
      return yield* new HostValidationError({
        message: "Transfer receipts do not match. Check both runner connections and retry.",
      });
    return second.data;
  });
