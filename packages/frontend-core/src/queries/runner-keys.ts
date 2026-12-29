export const runnerQueryKeys = {
  list: ["runners"] as const,
  tokens: ["runner-tokens"] as const,
  forgetPreview: (runnerId: string) => ["runner-forget-preview", runnerId] as const,
};
