import { z } from "zod";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
  type OutgoingHttpHeaders,
} from "node:http";
import { connect as tlsConnect } from "node:tls";
import { lookup } from "node:dns/promises";
import type { Duplex } from "node:stream";
import { once } from "node:events";
import {
  forwardCommandSchema,
  loopbackTarget,
  type PortForwardAccess,
  type PortForwardInput,
} from "@openducktor/contracts";
import {
  HOP_BY_HOP_HEADERS,
  proxyRequestHeaders,
  relayWebSocketUpgrade,
} from "./browser-preview-proxy";
import { type LocalExchange, portConnection } from "./forward-connection";

type Forward = { input: PortForwardInput; name: string; target: URL; sockets: Set<Duplex> };
export function createPortForwards(local: LocalExchange) {
  const previews = new Map<AbortController, PortForwardInput>();
  const forwards = new Map<string, Forward>();
  const names = new Map<string, Forward>();
  const servers = new Map<string, PortForwardAccess>();
  let port = 0;
  let started: Promise<void> | undefined;
  const server = createServer((req, res) => relay(req, res, null));
  server.on("upgrade", (req, socket, head) => relay(req, null, { socket, head }));
  server.on("clientError", (_, socket) => socket.destroy());
  const listen = async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    port = z.object({ port: z.int().positive() }).parse(address).port;
  };
  function relay(
    req: IncomingMessage,
    res: ServerResponse | null,
    upgrade: { socket: Duplex; head: Buffer } | null,
  ) {
    const forward = names.get(req.headers.host ?? "");
    const error = (message: string, status = 502) => {
      if (!res) {
        upgrade?.socket.destroy();
        return;
      }
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res
        .writeHead(status, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        })
        .end(message);
    };
    if (!forward) return error("Unknown forward.", 421);
    if (!req.url?.startsWith("/") || req.url.startsWith("//"))
      return error("Invalid request path.", 400);
    const { target, input } = forward;
    const access = servers.get(input.serverId);
    const secure = target.protocol === "https:";
    const number = Number(target.port || (secure ? 443 : 80));
    const failed = () =>
      error(
        `${input.runnerName} port ${number} did not answer. Check the runner and start the dev server, then reload.`,
      );
    if (input.serverId !== "local" && !access) return failed();
    const origin = "http://" + req.headers.host;
    const headers = proxyRequestHeaders(
      req.headers,
      target,
      (url) => !!url && URL.canParse(url) && new URL(url).origin === origin,
      !!upgrade,
    );
    const upstream = httpRequest({
      method: req.method,
      path: req.url ?? "/",
      headers,
      createConnection: () => {
        const tunnel = portConnection(
          input.runnerId,
          { purpose: "port", host: target.hostname, port: number },
          access ?? null,
          local,
        );
        forward.sockets.add(tunnel);
        tunnel.once("close", () => forward.sockets.delete(tunnel));
        return secure
          ? tlsConnect({
              socket: tunnel,
              servername: target.hostname.endsWith("localhost") ? target.hostname : undefined,
              rejectUnauthorized: false,
            })
          : tunnel;
      },
    });
    upstream.on("error", failed);
    upstream.on("response", (response) => {
      if (!res) {
        response.destroy();
        return failed();
      }
      if (!req.complete) {
        req.unpipe(upstream);
        req.resume();
      }
      const outgoing: OutgoingHttpHeaders = { ...response.headers };
      for (const name of HOP_BY_HOP_HEADERS) delete outgoing[name];
      delete outgoing.refresh;
      const location = response.headers.location;
      if (location) {
        const base = new URL(target.origin + req.url);
        if (!URL.canParse(location, base)) {
          response.destroy();
          return error("Invalid redirect.");
        }
        const url = new URL(location, base);
        if (url.origin === target.origin)
          outgoing.location = origin + url.pathname + url.search + url.hash;
        else if (loopbackTarget(url.hostname) || !["http:", "https:"].includes(url.protocol)) {
          response.destroy();
          return error(
            "This redirect leaves the forwarded port. Open the page in the OpenDucktor browser.",
          );
        }
      }
      if (response.headers["set-cookie"])
        outgoing["set-cookie"] = response.headers["set-cookie"].map((cookie) =>
          cookie.replace(/;\s*domain\s*=[^;]*/gi, ""),
        );
      response.on("error", () => res.destroy());
      res.writeHead(response.statusCode ?? 502, outgoing);
      response.pipe(res);
    });
    if (upgrade) {
      relayWebSocketUpgrade(upstream, upgrade.socket, upgrade.head);
    } else {
      res?.once("close", () => upstream.destroy());
      req.pipe(upstream);
    }
  }
  function remove(serverId: string, runnerId?: string) {
    for (const [lifetime, input] of previews) {
      if (input.serverId === serverId && (!runnerId || input.runnerId === runnerId))
        lifetime.abort();
    }
    for (const [key, item] of forwards) {
      if (item.input.serverId !== serverId || (runnerId && item.input.runnerId !== runnerId))
        continue;
      names.delete(item.name + ":" + port);
      forwards.delete(key);
      for (const socket of item.sockets) socket.destroy();
    }
  }
  return {
    preview(input: PortForwardInput, lifetime: AbortController) {
      const { serverId, runnerId } = input;
      if (serverId !== "local" && !servers.has(serverId))
        throw new Error("Reconnect to the server.");
      previews.set(lifetime, input);
      lifetime.signal.addEventListener("abort", () => previews.delete(lifetime), { once: true });
      return (resource: Parameters<typeof portConnection>[1]) => {
        lifetime.signal.throwIfAborted();
        const access = servers.get(serverId);
        if (serverId !== "local" && !access) throw new Error("Reconnect to the server.");
        return portConnection(runnerId, resource, access ?? null, local);
      };
    },
    async command(value: import("@openducktor/contracts").ForwardCommand) {
      const command = forwardCommandSchema.parse(value);
      if (command.type === "access") {
        if (command.serverId === "local" && command.access) throw new Error("Invalid server.");
        if (command.access) servers.set(command.serverId, command.access);
        else {
          servers.delete(command.serverId);
          remove(command.serverId);
        }
        return null;
      }
      if (command.type === "forget") {
        remove(command.serverId, command.runnerId);
        return null;
      }
      const { input } = command;
      const url = new URL(input.url);
      if (
        !loopbackTarget(url.hostname) ||
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.port === "0"
      )
        throw new Error("Use a loopback web address.");
      if (input.serverId !== "local" && !servers.has(input.serverId))
        throw new Error("Reconnect to the server.");
      await (started ??= listen());
      const key = JSON.stringify([input.serverId, input.runnerId, input.workspaceId, url.origin]);
      let item = forwards.get(key);
      if (!item) {
        item = {
          input,
          name: crypto.randomUUID() + ".localhost",
          target: new URL(url.origin),
          sockets: new Set(),
        };
        forwards.set(key, item);
        names.set(item.name + ":" + port, item);
      }
      const nameResolves = await lookup(item.name, { family: 4 }).then(
        (result) => result.address === "127.0.0.1",
        () => false,
      );
      return {
        url: `http://${item.name}:${port}${url.pathname}${url.search}${url.hash}`,
        nameResolves,
      };
    },
    close() {
      for (const lifetime of previews.keys()) lifetime.abort();
      for (const item of forwards.values()) remove(item.input.serverId);
      servers.clear();
      server.closeAllConnections();
      server.close();
    },
  };
}
