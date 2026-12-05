import type { RemoteSocket } from "@openducktor/host-client/remote/socket";
import { requireNativeModule } from "expo";
import type { NativeRemoteTransportDependencies } from "./native-remote-transport";

type SocketEvent = { id: string } & (
  | { kind: "open"; protocol: string }
  | { kind: "frame"; bytes: Uint8Array }
  | { kind: "closed"; failed: boolean }
);

const network = requireNativeModule<{
  openSocket(id: string, url: string, protocols: string[], headers: Record<string, string>): void;
  sendSocket(id: string, bytes: Uint8Array): void;
  closeSocket(id: string): void;
  addListener(name: "socketEvent", listener: (event: SocketEvent) => void): { remove(): void };
}>("OpenDucktorNetwork");

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

class DeviceWebSocket implements RemoteSocket {
  readonly #id = crypto.randomUUID();
  readonly #subscription: { remove(): void };
  binaryType: RemoteSocket["binaryType"] = "arraybuffer";
  protocol = "";
  readyState = CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data?: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string, protocols: string[], headers: Record<string, string>) {
    this.#subscription = network.addListener("socketEvent", (event) => {
      if (event.id !== this.#id) return;
      switch (event.kind) {
        case "open":
          if (this.readyState !== CONNECTING) return;
          this.protocol = event.protocol;
          this.readyState = OPEN;
          this.onopen?.();
          break;
        case "frame": {
          if (this.readyState !== OPEN) return;
          const { bytes } = event;
          const data =
            bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer
              : bytes.slice().buffer;
          this.onmessage?.({ data });
          break;
        }
        case "closed":
          this.readyState = CLOSED;
          this.#subscription.remove();
          if (event.failed) this.onerror?.();
          this.onclose?.();
          break;
      }
    });
    network.openSocket(this.#id, url, protocols, headers);
  }

  send(bytes: Parameters<RemoteSocket["send"]>[0]): void {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("The native host socket sends bytes.");
    network.sendSocket(this.#id, bytes);
  }

  close(): void {
    if (this.readyState >= CLOSING) return;
    this.readyState = CLOSING;
    network.closeSocket(this.#id);
  }
}

export const createNativeDeviceWebSocket: NativeRemoteTransportDependencies["createWebSocket"] = (
  url,
  protocols,
  { headers },
) => new DeviceWebSocket(url, protocols, headers);
