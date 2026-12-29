import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer as createSocketServer } from "node:net";
import * as Effect from "effect/Effect";

/** An HTTP server on loopback for its scope, at a port the system gives. */
export const onLoopback = (answer: RequestListener) =>
  Effect.acquireRelease(
    Effect.callback<Server>((resume) => {
      const server = createServer(answer);
      server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
    }),
    (server) =>
      Effect.callback<void>((resume) => {
        server.closeAllConnections();
        server.close(() => resume(Effect.void));
      }),
  );
export const portOf = (server: Server) => (server.address() as AddressInfo).port;
/** A port nothing listens on: one the system gave and took back. */
export const closedPort = () =>
  new Promise<number>((resolve) => {
    const server = createSocketServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
