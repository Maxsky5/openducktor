import type { TransferModel } from "@openducktor/contracts";
export type NativeRef = { externalSessionId: string; workingDirectory: string };
export type NativeMember = NativeRef & { parentId: string | null; model: TransferModel | null };
export type NativeContent = NativeMember & {
  digest: string;
  assets: { kind: "preview" | "screenshot"; id: string }[];
};
export interface RuntimeSessionTransferPort {
  sessionDirectory(ref: NativeRef): Promise<string | null>;
  tree(root: NativeRef): Promise<NativeMember[]>;
  exportSession(
    source: NativeRef,
  ): Promise<{ content: NativeContent; bytes: AsyncIterable<Uint8Array> }>;
  importSession(
    target: NativeRef,
    bytes: AsyncIterable<Uint8Array>,
    replacement?: TransferModel,
  ): Promise<NativeContent>;
  removeSession(session: NativeRef): Promise<void>;
}
