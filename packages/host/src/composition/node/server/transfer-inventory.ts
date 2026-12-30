import { transferAttachmentKey } from "../../../domain/transfer-attachment";
import { transferOwnerOf } from "@openducktor/contracts";
import { Effect } from "effect";
import type { RunnerOperationResult, TransferFile } from "@openducktor/contracts/runner-link";
import { relayTransferItem } from "../../../interface/runner-link/server/transfer-relay";
import { rebindLaunchFile, type Active } from "./transfer-admission";
import { invalid } from "./transfer-review";

export function createTransferInventory(a: Active) {
  const { input, move } = a;
  const { source, target, members } = a.review.ready;
  const { moveId } = move;
  const owner = transferOwnerOf(move);
  const start = { ...owner, moveId, side: "source" as const };
  const paths = new Map<string, string>();
  const copyParts = (files: TransferFile[], offset: number) =>
    Effect.gen(function* () {
      let cursor: string | null = offset ? String(offset) : null;
      let count = offset;
      let first = true;
      do {
        const page: RunnerOperationResult<"transfer.parts"> = yield* source.link.runner.invoke(
          "transfer.parts",
          {
            ...start,
            files: first ? files : [],
            ...(cursor && { cursor }),
          },
        );
        first = false;
        count += page.items.length;
        for (const item of page.items) {
          const member =
            item.kind === "native"
              ? members.find(
                  (s) => s.id === item.session.id && s.profileId === item.session.profileId,
                )
              : null;
          const replacement = input.replacements.find(
            (c) => c.memberId === member?.memberId,
          )?.model;
          const receipt = yield* relayTransferItem(
            owner,
            moveId,
            source.link,
            target.link,
            item,
            replacement,
          );
          if (item.kind === "file" && item.key.kind === "launch") {
            if (!receipt.attachmentPath)
              return yield* invalid("The target did not stage " + item.key.basename);
            rebindLaunchFile(a, item.key, receipt.attachmentPath);
          }
          if (item.kind === "file" && item.key.kind === "queue" && receipt.attachmentPath)
            paths.set(
              transferAttachmentKey(item.key.submissionId, item.key.basename),
              receipt.attachmentPath,
            );
        }
        cursor = page.next;
      } while (cursor);
      return count;
    });

  return { paths, copyParts };
}
