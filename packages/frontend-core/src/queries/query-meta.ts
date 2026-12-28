import type { RunnerId } from "@openducktor/contracts";
import "@tanstack/react-query";

declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: {
      /** The checkout of a Git directory read whose key ends with its checkout. */
      checkoutIdentity?: string | null;
      /**
       * Host recovery does not refetch this read. Use it for device reads that do not follow the
       * host and for reads that report their own failures.
       */
      skipHostRecovery?: true;
      /** An external preview can change when an agent works in a different directory. */
      externalPreview?: { readonly runnerId: RunnerId; readonly rootPath: string };
      /** A runner-owned host file that workspace file refreshes invalidate when under its root. */
      localFile?: {
        readonly runnerId: RunnerId;
        readonly path: string;
      };
    };
  }
}
