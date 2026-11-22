import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { errorMessage, HostOperationError, isPathNotFoundError } from "../../effect/host-errors";

export const fileError = (operation: string, path: string, cause: unknown, message: string) =>
  new HostOperationError({
    operation: `agentAssets.${operation}`,
    message: `${message} (${path}): ${errorMessage(cause)}`,
    cause,
    details: { path },
  });

export const realDestination = async (path: string): Promise<string> => {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    const real = await realpath(current).catch((cause: unknown) => {
      if (isPathNotFoundError(cause)) return null;
      throw cause;
    });
    if (real) return join(real, ...missing.reverse());
    const parent = dirname(current);
    if (parent === current) return path;
    missing.push(basename(current));
    current = parent;
  }
};

class OutsideRootError extends Error {
  override readonly name = "OutsideRootError";
}

const isInside = (root: string, path: string) => {
  const relation = relative(root, path);
  return relation !== ".." && !relation.startsWith(`..${sep}`) && !isAbsolute(relation);
};

export const requireInside = async (root: string | null, path: string): Promise<string> => {
  const destination = await realDestination(path);
  if (root === null) return destination;
  const realRoot = await realDestination(root);
  if (!isInside(realRoot, destination)) {
    throw new OutsideRootError(
      `${path} leads to ${destination}, outside the repository ${realRoot}. OpenDucktor changes repository assets only inside the repository. Remove the link or change the file there.`,
    );
  }
  return destination;
};
