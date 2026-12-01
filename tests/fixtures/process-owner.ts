import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import { processRecords } from "../../src/home/processes.ts";
import { makeCommandBroker } from "../../src/quark-host/command-broker.ts";

const [home, port] = process.argv.slice(2);
if (!home || !port) throw new Error("Expected home and TCP port");
const connect = `const s=require('node:net').connect(${Number(port)},'127.0.0.1',()=>s.write(String(process.pid)+'\\n'));`;
// Its broker's scope never closes: the test ends this process outright.
const broker = Effect.runSync(
  makeCommandBroker(
    { node: process.execPath, entry: resolve("artifacts/test/command-launcher.mjs") },
    processRecords(home),
    () => Effect.void,
  ).pipe(Scope.provide(Effect.runSync(Scope.make()))),
);
await Effect.runPromise(
  broker.receive({
    action: "start",
    command: "tree",
    file: process.execPath,
    args: [
      "-e",
      `${connect}require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(connect)}],{stdio:'ignore'});`,
    ],
    options: {},
  }),
);
