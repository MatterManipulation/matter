import { createServer } from "node:net";

/** A free port below every range a system hands out on its own (Linux's
 * from 32768, macOS's from 49152): no other socket on a busy machine takes
 * it between two starts, as one the system picked can be. */
export async function steadyPort() {
  for (let tries = 0; tries < 50; tries++) {
    const port = 20_000 + Math.floor(Math.random() * 12_000);
    const probe = createServer();
    const free = await new Promise<boolean>((done) => {
      probe.once("error", () => done(false));
      probe.listen(port, "127.0.0.1", () => done(true));
    });
    if (!free) continue;
    await new Promise<void>((done) => probe.close(() => done()));
    return port;
  }
  throw new Error("No free port below 32000");
}
