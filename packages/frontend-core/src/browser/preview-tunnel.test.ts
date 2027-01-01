import { expect, test } from "bun:test";
import { previewDestination } from "./preview-tunnel";

async function connect(address: number[]) {
  const data = [5, 1, 0, 5, 1, 0, ...address, 0x0b, 0xb8];
  return previewDestination({
    async readExactly(length) {
      return Uint8Array.from(data.splice(0, length));
    },
    async write(reply) {
      expect([...reply]).toEqual([5, 0]);
    },
  });
}
test("a preview accepts only loopback CONNECT destinations", async () => {
  const localhost = [...new TextEncoder().encode("localhost")];
  for (const [type, address, host] of [
    [1, [127, 0, 0, 1], "127.0.0.1"],
    [3, [localhost.length, ...localhost], "localhost"],
    [4, [...Array(15).fill(0), 1], "[::1]"],
  ] as const) {
    expect(await connect([type, ...address])).toEqual({ purpose: "port", host, port: 3000 });
  }
  await expect(connect([1, 192, 168, 0, 1])).rejects.toThrow("loopback");
  const remote = [...new TextEncoder().encode("localhost.example.com")];
  await expect(connect([3, remote.length, ...remote])).rejects.toThrow("loopback");
});
