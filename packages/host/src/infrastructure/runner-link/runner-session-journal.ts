import { encodeHostChannelFrame } from "@openducktor/contracts";
import type { ServerLinkPort } from "../../ports/server-request-port";

/**
 * The session fact journal of a runner. It sends each fact to the server with the next cursor.
 * The cursors start at 1 for each runner run.
 */
export const createRunnerSessionJournal = ({
  sendFrame,
  log,
}: {
  sendFrame(frame: Uint8Array): void;
  log(message: string): void;
}): ServerLinkPort["journal"] => {
  let last = 0;
  let sealed = false;
  return {
    append: (fact) => {
      if (sealed) {
        log(`The sealed session fact journal refused a ${fact.kind} fact.`);
        return;
      }
      last += 1;
      sendFrame(
        encodeHostChannelFrame({ type: "journal_frame", cursor: last }, JSON.stringify(fact)),
      );
    },
    lastCursor: () => last,
    seal: () => {
      sealed = true;
      return last;
    },
  };
};
