import type { TaskAssetMediaType, TaskAssetScope } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { TaskStoreError } from "./task-repository-ports";

export type TaskAssetRecord = {
  id: string;
  taskId: string;
  scope: TaskAssetScope;
  originalName: string;
  mediaType: string;
  byteSize: number;
  createdAt: Date;
};

export type NewTaskAssetRecord = Omit<TaskAssetRecord, "taskId" | "mediaType"> & {
  mediaType: TaskAssetMediaType;
};

export type TaskAssetRegistryPort = {
  taskExists(input: {
    workspaceId: string;
    taskId: string;
  }): Effect.Effect<boolean, TaskStoreError>;
  assetIdExists(input: {
    workspaceId: string;
    assetId: string;
  }): Effect.Effect<boolean, TaskStoreError>;
  getAsset(input: {
    workspaceId: string;
    taskId: string;
    scope: TaskAssetScope;
    assetId: string;
  }): Effect.Effect<TaskAssetRecord | null, TaskStoreError>;
  listAssets(input: {
    workspaceId: string;
    taskId: string;
    scope: TaskAssetScope;
  }): Effect.Effect<TaskAssetRecord[], TaskStoreError>;
  registerAssets(input: {
    workspaceId: string;
    taskId: string;
    assets: NewTaskAssetRecord[];
  }): Effect.Effect<void, TaskStoreError>;
};
