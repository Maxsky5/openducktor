import { z } from "zod";
import {
  type BrowserNavigation,
  browserTabIdSchema,
  devicePageSchema,
} from "./browser-tab-schemas";
import { hostChannelErrorSchema } from "./host-channel-schemas";
import { remoteConnectionTokenSchema } from "./remote-host-schemas";
import { runnerIdSchema } from "./runner-id-schemas";

export const RUNNER_STREAM_PROTOCOL = "openducktor-runner-stream.v1";
export const STREAM_CHUNK_BYTES = 64 * 1024;

/** Accept only canonical loopback literals. Never resolve a supplied name with DNS. */
export function loopbackTarget(host: string): string | null {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (name === "[::1]" || name === "[::]") return "::1";
  if (name === "0.0.0.0" || name === "localhost" || /^(?:[\w-]+\.)+localhost$/.test(name))
    return "127.0.0.1";
  return name.startsWith("127.") && z.ipv4().safeParse(name).success ? name : null;
}

export const clientStreamResourceSchema = z.discriminatedUnion("purpose", [
  z.strictObject({
    purpose: z.literal("port"),
    host: z
      .string()
      .max(254)
      .refine((host) => loopbackTarget(host) !== null),
    port: z.int().min(1).max(65535),
  }),
  z.strictObject({
    purpose: z.literal("browser_view"),
    tabId: browserTabIdSchema,
    clientId: z.string().min(1).max(256),
  }),
]);
export type ClientStreamResource = z.infer<typeof clientStreamResourceSchema>;
const data = z.strictObject({ type: z.literal("data") });
export const streamSocketClientFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("open"),
    runnerId: runnerIdSchema,
    resource: clientStreamResourceSchema,
  }),
  data,
]);
export const streamSocketServerFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("credit"), bytes: z.int().positive() }),
  data,
  z.strictObject({ type: z.literal("end") }),
  z.strictObject({ type: z.literal("failed"), error: hostChannelErrorSchema }),
]);
export type StreamSocketClientFrame = z.infer<typeof streamSocketClientFrameSchema>;
export type StreamSocketServerFrame = z.infer<typeof streamSocketServerFrameSchema>;

export const portForwardInputSchema = z.strictObject({
  serverId: z.string().min(1),
  workspaceId: z.string().min(1),
  runnerId: runnerIdSchema,
  runnerName: z.string().min(1),
  url: z.url().max(8192),
});
export const portForwardAccessSchema = z.strictObject({
  endpoint: z.url({ protocol: /^https?$/ }),
  connectionId: z.uuid(),
  connectionToken: remoteConnectionTokenSchema,
});
export type PortForwardAccess = z.infer<typeof portForwardAccessSchema>;
export type PortForwardInput = z.infer<typeof portForwardInputSchema>;
export type PortForwardBridge = {
  open(input: PortForwardInput): Promise<{ url: string; nameResolves: boolean }>;
  setServerAccess(serverId: string, access: PortForwardAccess | null): Promise<void>;
  forgetRunner(serverId: string, runnerId: string): Promise<void>;
};
export const devicePageEventSchema = z.strictObject({
  tabId: browserTabIdSchema,
  /** The new state of the page, or null when the page ended. */
  page: devicePageSchema.nullable(),
  /** The first event of a page that another page opened. */
  openerTabId: browserTabIdSchema.optional(),
});
export type DevicePageEvent = z.infer<typeof devicePageEventSchema>;
/**
 * The pages of other runners that the desktop app renders on this computer. The host does not know
 * these pages.
 */
export type DevicePagesBridge = {
  subscribe(listener: (event: DevicePageEvent) => void): () => void;
  /** Opens a loopback page of the runner through a tunnel. */
  open(tabId: string, input: PortForwardInput): Promise<void>;
  navigate(tabId: string, navigation: BrowserNavigation): Promise<void>;
  close(tabId: string): Promise<void>;
};
export const forwardCommandSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("open"), input: portForwardInputSchema }),
  z.strictObject({
    type: z.literal("access"),
    serverId: z.string().min(1),
    access: portForwardAccessSchema.nullable(),
  }),
  z.strictObject({
    type: z.literal("forget"),
    serverId: z.string().min(1),
    runnerId: runnerIdSchema,
  }),
]);
export type ForwardCommand = z.infer<typeof forwardCommandSchema>;
export function portForwardBridge(
  call: (command: ForwardCommand) => Promise<{ url: string; nameResolves: boolean } | null>,
): PortForwardBridge {
  return {
    async open(input) {
      const result = await call({ type: "open", input });
      if (!result) throw new Error("The shell did not open a forward.");
      return result;
    },
    async setServerAccess(serverId, access) {
      await call({ type: "access", serverId, access });
    },
    async forgetRunner(serverId, runnerId) {
      await call({ type: "forget", serverId, runnerId });
    },
  };
}
