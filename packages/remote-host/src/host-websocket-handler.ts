import { openClientStream, type ClientStreamSocketData } from "./client-stream-socket";
import { RUNNER_STREAM_PROTOCOL } from "@openducktor/contracts";
import { type RunnerSocketData, openRunnerSocket, checkRunnerSocket } from "./runner-socket";
import {
  HOST_CHANNEL_MAX_CLIENT_MESSAGE_BYTES,
  HOST_CHANNEL_SUBPROTOCOL,
  TERMINAL_PROTOCOL_SUBPROTOCOL,
} from "@openducktor/contracts";
import {
  hostChannelWebSocketHandler,
  type HostChannelSocket,
  type HostChannelSocketData,
} from "./host-channel";
import type { NodeServerSocket, NodeWebSocketHandler } from "./node-fetch-server";
import {
  terminalWebSocketHandler,
  type TerminalServerSocket,
  type TerminalWebSocketData,
} from "./terminals/terminal-websocket-handler";

/** The data of a host WebSocket: a terminal connection or a host channel. */
export type HostWebSocketData =
  | TerminalWebSocketData
  | HostChannelSocketData
  | RunnerSocketData
  | ClientStreamSocketData;
type HostWebSocketServerSocket = NodeServerSocket<HostWebSocketData>;

/** The socket routes of a host listener and the subprotocol that each one selects. */
export const HOST_SOCKET_PROTOCOLS: ReadonlyMap<string, string> = new Map([
  ["/runner-stream", RUNNER_STREAM_PROTOCOL],
  ["/terminal", TERMINAL_PROTOCOL_SUBPROTOCOL],
  ["/channel", HOST_CHANNEL_SUBPROTOCOL],
]);

const isStream = (
  socket: HostWebSocketServerSocket,
): socket is NodeServerSocket<ClientStreamSocketData> => socket.data.kind === "client_stream";
const isChannel = (socket: HostWebSocketServerSocket): socket is HostChannelSocket =>
  socket.data.kind === "channel";
const isRunner = (
  socket: HostWebSocketServerSocket,
): socket is NodeServerSocket<RunnerSocketData> => socket.data.kind === "runner";
// SAFETY: the handlers check both other members of the union before calling this function.
const asTerminal = (socket: HostWebSocketServerSocket): TerminalServerSocket =>
  socket as TerminalServerSocket;

/**
 * Routes each socket to its handler. The terminal handler enforces its own smaller frame limit.
 */
export const hostWebSocketHandler: NodeWebSocketHandler<HostWebSocketData> = {
  perMessageDeflate: true,
  maxPayloadLength: HOST_CHANNEL_MAX_CLIENT_MESSAGE_BYTES,
  heartbeat(socket) {
    if (isRunner(socket)) checkRunnerSocket(socket.data);
  },
  open(socket) {
    if (isStream(socket)) {
      socket.data.session = openClientStream(socket);
      return;
    }
    if (isRunner(socket)) return openRunnerSocket(socket);
    if (isChannel(socket)) hostChannelWebSocketHandler.open(socket);
    else terminalWebSocketHandler.open(asTerminal(socket));
  },
  message(socket, data) {
    if (isStream(socket)) return socket.data.session?.message(data);
    if (isRunner(socket)) return socket.data.socket?.message(data);
    if (isChannel(socket)) hostChannelWebSocketHandler.message(socket, data);
    else terminalWebSocketHandler.message(asTerminal(socket), data);
  },
  drain(socket) {
    if (isStream(socket)) return socket.data.session?.drain();
    if (isRunner(socket)) return socket.data.socket?.drain();
    if (isChannel(socket)) hostChannelWebSocketHandler.drain(socket);
    else terminalWebSocketHandler.drain(asTerminal(socket));
  },
  close(socket) {
    if (isStream(socket)) return socket.data.session?.close();
    if (isRunner(socket))
      return socket.data.socket?.disconnected(new Error("The runner socket closed."));
    if (isChannel(socket)) hostChannelWebSocketHandler.close(socket);
    else terminalWebSocketHandler.close(asTerminal(socket));
  },
};
