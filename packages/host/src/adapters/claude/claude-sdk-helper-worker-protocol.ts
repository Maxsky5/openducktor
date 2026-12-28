import {
  deleteSession,
  forkSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  renameSession,
  resolveSettings,
} from "@anthropic-ai/claude-agent-sdk";

export type ClaudeSdkHelpers = {
  readonly listSessions: typeof listSessions;
  readonly getSessionInfo: typeof getSessionInfo;
  readonly getSessionMessages: typeof getSessionMessages;
  readonly forkSession: typeof forkSession;
  readonly deleteSession: typeof deleteSession;
  readonly renameSession: typeof renameSession;
  readonly resolveSettings: typeof resolveSettings;
};

export type ClaudeSdkHelperMethod = keyof ClaudeSdkHelpers;

type ClaudeSdkHelperArgs<Method extends ClaudeSdkHelperMethod> = Parameters<
  ClaudeSdkHelpers[Method]
>;

export type ClaudeSdkHelperResult<Method extends ClaudeSdkHelperMethod = ClaudeSdkHelperMethod> = {
  [Key in Method]: Awaited<ReturnType<ClaudeSdkHelpers[Key]>>;
}[Method];

type ClaudeSdkHelperCall<Method extends ClaudeSdkHelperMethod = ClaudeSdkHelperMethod> = {
  [Key in Method]: {
    readonly method: Key;
    readonly args: ClaudeSdkHelperArgs<Key>;
  };
}[Method];

export type ClaudeSdkHelperRequest = ClaudeSdkHelperCall & {
  readonly id: number;
};

export type ClaudeSdkHelperSuccessReply = {
  readonly id: number;
  readonly ok: true;
  readonly result: ClaudeSdkHelperResult;
};

export type ClaudeSdkHelperReply =
  | ClaudeSdkHelperSuccessReply
  | {
      readonly id: number;
      readonly ok: false;
      readonly error: string;
    };

type HelperHandlers = {
  readonly [Method in ClaudeSdkHelperMethod]: (
    args: ClaudeSdkHelperArgs<Method>,
  ) => Promise<ClaudeSdkHelperResult<Method>>;
};

const handlers = {
  listSessions: (args) => listSessions(...args),
  getSessionInfo: (args) => getSessionInfo(...args),
  getSessionMessages: (args) => getSessionMessages(...args),
  forkSession: (args) => forkSession(...args),
  deleteSession: (args) => deleteSession(...args),
  renameSession: (args) => renameSession(...args),
  resolveSettings: (args) => resolveSettings(...args),
} satisfies HelperHandlers;

export const claudeSdkHelperMethods =
  // SAFETY: `handlers` has exactly the keys of `ClaudeSdkHelpers`.
  Object.keys(handlers) as ClaudeSdkHelperMethod[];

export const invokeDirectClaudeSdkHelper = (
  method: ClaudeSdkHelperMethod,
  args: ClaudeSdkHelperRequest["args"],
): Promise<ClaudeSdkHelperResult> => {
  // SAFETY: Callers pair each `method` discriminant with its matching `args` tuple.
  const handler = handlers[method] as (
    args: ClaudeSdkHelperRequest["args"],
  ) => Promise<ClaudeSdkHelperResult>;
  return handler(args);
};
