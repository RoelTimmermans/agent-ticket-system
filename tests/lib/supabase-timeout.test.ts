import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { SUPABASE_TIMEOUT_MS, withTimeout } from "@/lib/supabase/timeout";

let server: Server | undefined;
const sockets = new Set<import("node:net").Socket>();

async function hangingServer(): Promise<string> {
  server = createServer(() => {
    /* antwoordt nooit */
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

describe("withTimeout", () => {
  it("breekt een aanroep af die niet antwoordt, met een TimeoutError", async () => {
    const url = await hangingServer();
    const started = Date.now();
    await expect(withTimeout(80)(url)).rejects.toMatchObject({ name: "TimeoutError" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("laat het signaal van de aanroeper ook gelden", async () => {
    const url = await hangingServer();
    const controller = new AbortController();
    const pending = withTimeout(10_000)(url, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("laat een snelle aanroep ongemoeid", async () => {
    server = createServer((_req, res) => res.end("ok"));
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect(await (await withTimeout(1_000)(url)).text()).toBe("ok");
  });

  it("de grens in productie is kort genoeg voor een serverless-functie", () => {
    expect(SUPABASE_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });
});
