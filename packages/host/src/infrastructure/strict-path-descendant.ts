import path from "node:path";

/** Tells if the candidate is below the root. The root itself is not. It does not resolve links. */
export const isStrictPathDescendant = (root: string, candidate: string): boolean => {
  const relativePath = path.relative(root, candidate);
  return (
    relativePath !== "" &&
    !path.isAbsolute(relativePath) &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`)
  );
};
