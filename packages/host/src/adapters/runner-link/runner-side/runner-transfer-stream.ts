import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import type { RunnerStreamHandler } from "../../../ports/runner-stream-port";
import {
  planDirectory,
  type CleanupPlan,
  type SharedCleanupEntry,
} from "../../../ports/transfer-cleanup";
import type { TransferFolderPort } from "../../../ports/transfer-folder-port";
import { transferGit as git } from "../../../adapters/git/transfer-git";
import {
  invalid,
  ref,
  type TransferResources,
} from "../../../application/runner-steps/transfers/runner-transfer-resources";
/** The prepared folder of a move, which can take the sessions and the files. */
const ownsFolder = (plan: CleanupPlan) =>
  plan.pending.some(
    (p) => (p.item.kind === "worktree" || p.item.kind === "folder") && p.state === "owned",
  );

/**
 * Runs the write of an item. Settlement waits for its outcome, also when the relay is cancelled,
 * because it removes what the write created.
 */
const trackImport = async (
  current: { importing?: Promise<void> },
  work: () => Promise<void>,
): Promise<void> => {
  const importing = work();
  current.importing = Promise.allSettled([importing]).then(() => undefined);
  try {
    await importing;
  } finally {
    delete current.importing;
  }
};

export function createTransferStream(
  {
    localDigest,
    files,
    checkout,
    destination,
    native,
    reservation,
    gitReservation,
    folderReservation,
    begin,
    store,
  }: TransferResources,
  folder: TransferFolderPort,
) {
  const stream: RunnerStreamHandler = async (resource, channel, signal) => {
    if (resource.purpose !== "runner_transfer") throw invalid("Expected a transfer stream.");
    const s = resource,
      item = s.item;
    const run = <A>(effect: Effect.Effect<A, Error>) => Effect.runPromise(effect, { signal });
    const hash = createHash("sha256");
    let size = 0;
    const record = (chunk: Uint8Array) => {
      size += chunk.length;
      hash.update(chunk);
    };
    const write = async (chunk: Uint8Array) => {
      record(chunk);
      await channel.write(chunk);
    };
    async function* incoming() {
      for (;;) {
        const chunk = await channel.read();
        if (!chunk) return;
        record(chunk);
        yield chunk;
      }
    }
    let attachmentPath: string | undefined;
    if (s.direction === "read" && s.side === "source") {
      if (item.kind === "pack") {
        const { r, plan } = await run(gitReservation(s));
        if (item.git.fingerprint !== plan.git?.fingerprint) throw invalid("Unknown Git snapshot.");
        await git.send(plan.worktreePath, plan.git, r.tips, write, signal);
      } else if (item.kind === "folder") {
        const { plan } = await run(folderReservation(s));
        if (item.fingerprint !== plan.fingerprint) throw invalid("Unknown session folder.");
        await folder.send(plan.folderPath, write, signal);
      } else {
        const r = await run(reservation(s));
        if (!r.items.some((entry) => isDeepStrictEqual(entry, item)))
          throw invalid("This transfer does not include that item.");
        if (item.kind === "native") {
          const port = await run(native(s, item.session));
          const result = await port.exportSession(ref(planDirectory(r.plan), item.session));
          if (result.content.digest !== item.digest)
            throw invalid("Session changed during capture.");
          for await (const bytes of result.bytes) await write(bytes);
        } else {
          const data = await run(files(s).read(item.key));
          if (!data) throw invalid("File missing during transfer.");
          await write(data);
        }
      }
    } else if (s.direction === "write" && s.side === "target") {
      if (item.kind === "pack") {
        const repo = await run(checkout(s)),
          dir = await run(destination(s));
        const r = await run(begin(s, repo, dir));
        await git.receive(repo, s.moveId, item.git, incoming(), signal);
        r.plan.git = item.git;
        await run(store.transfers.save(s, r.plan));
      } else if (item.kind === "folder") {
        const { r: current, plan } = await run(folderReservation(s));
        if (!ownsFolder(plan)) throw invalid("Prepare the target folder first.");
        await trackImport(current, () => folder.receive(plan.folderPath, incoming(), signal));
      } else {
        const current = await run(reservation(s));
        const { plan, profiles } = current;
        if (!ownsFolder(plan)) throw invalid("Prepare the target folder first.");
        if (item.kind === "native") {
          const mapped = profiles.find(
            (p) => p.kind === item.session.kind && p.sourceProfileId === item.session.profileId,
          );
          if (!mapped) throw invalid("Select a target profile for " + item.session.id);
          const session = { ...item.session, profileId: mapped.targetProfileId };
          const port = await run(native(s, session));
          const target = ref(planDirectory(plan), session);
          if ((await port.sessionDirectory(target)) !== null)
            throw invalid("The target already has session " + session.id);
          signal.throwIfAborted();
          const entry: SharedCleanupEntry = {
            state: "intent",
            item: { kind: "session", session, digest: item.digest },
          };
          plan.pending.unshift(entry);
          await trackImport(current, async () => {
            await run(store.transfers.save(s, plan));
            signal.throwIfAborted();
            const content = await port.importSession(target, incoming(), item.replacement);
            entry.item = { kind: "session", session, digest: localDigest(content) };
            entry.state = "owned";
            await Effect.runPromise(store.transfers.save(s, plan));
            if (content.digest !== item.digest) throw invalid("Session digest mismatch.");
          });
        } else {
          const chunks: Uint8Array[] = [];
          for await (const chunk of incoming()) chunks.push(chunk);
          const bytes = Buffer.concat(chunks);
          const target = files(s);
          const key = item.key;
          const localName = target.resolve(key);
          const old = await run(target.read(key));
          if (old && !bytes.equals(old)) throw invalid("File collision at " + localName);
          if (!old) {
            const entry: SharedCleanupEntry = {
              state: "intent",
              item: {
                kind: "file",
                key,
                localName,
                digest: hash.copy().digest("hex"),
              },
            };
            plan.pending.unshift(entry);
            await trackImport(current, async () => {
              await run(store.transfers.save(s, plan));
              signal.throwIfAborted();
              await Effect.runPromise(target.write(key, bytes));
              entry.state = "owned";
              await Effect.runPromise(store.transfers.save(s, plan));
            });
          }
          if (key.kind === "queue" || key.kind === "launch") attachmentPath = localName;
        }
      }
    } else throw invalid("Wrong transfer stream direction.");
    return {
      result: { size, digest: hash.digest("hex"), ...(attachmentPath && { attachmentPath }) },
    };
  };
  return stream;
}
