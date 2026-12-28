import path from "node:path";

/** Tells if the candidate is the root or below it. It compares path text and resolves no links. */
export const isPathInside = (root: string, candidate: string): boolean => {
  const relativePath = path.relative(root, candidate);
  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
};

/** Tells if the candidate is below the root. The root itself is not. */
export const isStrictPathDescendant = (root: string, candidate: string): boolean =>
  path.relative(root, candidate) !== "" && isPathInside(root, candidate);
