import { loopbackTarget } from "@openducktor/contracts";

export type PreviewSocket = {
  readExactly(length: number): Promise<Uint8Array>;
  write(bytes: Uint8Array): Promise<void>;
};

// The browser uses SOCKS5 only for loopback. Never resolve a name on the client.
export async function previewDestination(
  { readExactly, write }: PreviewSocket,
  webKitHost?: string,
) {
  const [version, count] = await readExactly(2);
  if (version !== 5 || !count || !(await readExactly(count)).includes(0))
    throw new Error("The browser must support SOCKS5.");
  await write(Uint8Array.of(5, 0));
  const [protocol, command, reserved, type] = await readExactly(4);
  if (protocol !== 5 || command !== 1 || reserved !== 0)
    throw new Error("Only SOCKS5 CONNECT is supported.");
  let host: string;
  if (type === 1) host = (await readExactly(4)).join(".");
  else if (type === 3) {
    const length = (await readExactly(1))[0];
    if (!length) throw new Error("Missing browser hostname.");
    host = new TextDecoder().decode(await readExactly(length));
  } else if (type === 4) {
    const ip = await readExactly(16);
    if (ip.slice(0, 15).some(Boolean) || ip[15] !== 1) throw new Error("Expected IPv6 loopback.");
    host = "[::1]";
  } else throw new Error("Unsupported proxy address.");
  const port = await readExactly(2);
  const number = port[0]! * 256 + port[1]!;
  if (webKitHost && host === "odtp.test") host = webKitHost;
  if (!loopbackTarget(host) || !number) throw new Error("Expected a loopback port.");
  return { purpose: "port" as const, host, port: number };
}

export const previewConnected = Uint8Array.of(5, 0, 0, 1, 0, 0, 0, 0, 0, 0);
