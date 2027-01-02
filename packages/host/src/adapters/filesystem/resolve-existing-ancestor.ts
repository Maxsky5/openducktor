import path from "node:path";
import { hasErrorCode } from "./filesystem-error-code";
import { plainFiles } from "./plain-files";

/** The real path of an entry that can be missing, through its nearest existing parent. */
export const resolvePathThroughExistingAncestor = (
  inputPath: string,
  missingSegments: string[] = [],
): Promise<string> => {
  const absolutePath = path.resolve(inputPath);
  return plainFiles.realpath(absolutePath).then(
    (canonicalAncestor) => path.join(canonicalAncestor, ...missingSegments),
    (cause: unknown) => {
      if (!hasErrorCode(cause, "ENOENT")) {
        throw cause;
      }
      const parentPath = path.dirname(absolutePath);
      if (parentPath === absolutePath) {
        throw cause;
      }
      return resolvePathThroughExistingAncestor(parentPath, [
        path.basename(absolutePath),
        ...missingSegments,
      ]);
    },
  );
};
