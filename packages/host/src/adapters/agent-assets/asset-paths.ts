import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { errorMessage, HostOperationError, isPathNotFoundError } from "../../effect/host-errors";
import { isPathInside } from "../../infrastructure/path-containment";

export const fileError = (operation: string, path: string, cause: unknown, message: string) =>
  new HostOperationError({
    operation: `agentAssets.${operation}`,
    message: `${message} (${path}): ${errorMessage(cause)}`,
    cause,
    details: { path },
  });

export const orNullIfMissing = <A>(read: Promise<A>): Promise<A | null> =>
  read.catch((cause: unknown) => {
    if (isPathNotFoundError(cause)) return null;
    throw cause;
  });

export const realDestination = async (path: string): Promise<string> => {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    const real = await orNullIfMissing(realpath(current));
    if (real) return join(real, ...missing.reverse());
    const parent = dirname(current);
    if (parent === current) return path;
    missing.push(basename(current));
    current = parent;
  }
};

export const requireInside = async (root: string | null, path: string): Promise<string> => {
  const destination = await realDestination(path);
  if (root === null) return destination;
  const realRoot = await realDestination(root);
  if (!isPathInside(realRoot, destination)) {
    throw new Error(
      `${path} leads to ${destination}, outside the repository ${realRoot}. OpenDucktor changes repository assets only inside the repository. Remove the link or change the file there.`,
    );
  }
  return destination;
};
