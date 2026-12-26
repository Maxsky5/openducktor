import { Effect } from "effect";
import { echoSessionTool, withMcpBridge } from "../adapters/mcp/test-support/mcp-connection-bridge";

// A host process with the real bridge. It prints its URL, and it runs until its input ends. A call
// with the query "hold" never ends. The query "slow" takes 1.5 seconds. The query "large" gets an
// answer of 1 MB.
let openCalls = 0;
await withMcpBridge(
  async (hostUrl) => {
    console.log(hostUrl);
    for await (const _ of process.stdin);
    console.log(`open calls: ${openCalls}`);
  },
  {
    invokeSessionTool: (name, body) => {
      const { query } = Object(body);
      if (query === "large")
        return echoSessionTool(name, { ...Object(body), text: "x".repeat(1e6) });
      if (query === "slow")
        return Effect.sleep("1500 millis").pipe(Effect.andThen(echoSessionTool(name, body)));
      if (query !== "hold") return echoSessionTool(name, body);
      openCalls += 1;
      return Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => void (openCalls -= 1))));
    },
  },
);
