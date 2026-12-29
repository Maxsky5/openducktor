/** Waits until `check` is true. It fails when that takes longer than `timeoutMs`. */
export const waitFor = async (
  check: () => boolean | Promise<boolean>,
  { description = "the condition", timeoutMs = 1_000 } = {},
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    await Bun.sleep(1);
  }
};
