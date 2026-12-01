import type { MethodCall } from "../src/sdk/desktop.ts";
import { runNow } from "../src/testing/hosted-calls.ts";
import type { QuarkHost, Supervisor } from "./host-fixture.ts";

/** A call as Matter's page makes it: for the run the quark is in now, which
 * the host refuses once the quark has started again. */
export const callNow = (
  host: Pick<QuarkHost, "state" | "callForRun">,
  quark: string,
  call: MethodCall,
  signal: AbortSignal = new AbortController().signal,
) => host.callForRun(quark, call, signal, runNow(host.state, quark));

/** `callNow`, through main's supervisor, under `requestId`, which `cancel` ends. */
export const callNowOn = (
  supervisor: Pick<Supervisor, "state" | "callForRun">,
  quark: string,
  requestId: string,
  call: MethodCall,
) => supervisor.callForRun(quark, requestId, call, runNow(supervisor.state, quark));
