import { parentPort } from "node:worker_threads";
import {
  invokeDirectClaudeSdkHelper,
  type ClaudeSdkHelperReply,
  type ClaudeSdkHelperRequest,
} from "./claude-sdk-helper-worker-protocol";

const port = parentPort;
if (!port) {
  throw new Error("claude-sdk-helper-worker must run in a worker thread.");
}

port.on("message", (request: ClaudeSdkHelperRequest) => {
  void invokeDirectClaudeSdkHelper(request.method, request.args).then(
    (result) => {
      const reply: ClaudeSdkHelperReply = { id: request.id, ok: true, result };
      port.postMessage(reply);
    },
    (cause: unknown) => {
      const reply: ClaudeSdkHelperReply = {
        id: request.id,
        ok: false,
        error: cause instanceof Error ? cause.message : String(cause),
      };
      port.postMessage(reply);
    },
  );
});
