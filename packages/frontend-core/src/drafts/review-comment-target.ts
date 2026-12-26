/** The short target of a review comment: the file name and its lines, such as `auth.ts:42–48`. */
export const reviewCommentTarget = (
  filePath: string,
  startLine: number,
  endLine: number,
): string => {
  const name = filePath.slice(filePath.lastIndexOf("/") + 1);
  const first = Math.min(startLine, endLine);
  const last = Math.max(startLine, endLine);
  return first === last ? `${name}:${first}` : `${name}:${first}–${last}`;
};
