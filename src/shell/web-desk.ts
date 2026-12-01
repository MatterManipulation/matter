import * as Context from "effect/Context";
import type { DESK } from "../contract/desk.ts";
import type { WebDeskEvent } from "../contract/desk-web.ts";

/** What the server's call `K` of the shell's web surfaces and pages takes. */
export type WebDeskInput<K extends keyof typeof DESK.calls.web> =
  (typeof DESK.calls.web)[K]["args"]["Type"][0];

/** Where the shell says what happened, in the turn it happens: told to the
 * server over the desk's connection, in order. */
export class WebDeskSaid extends Context.Service<
  WebDeskSaid,
  { readonly said: (event: WebDeskEvent) => void }
>()("@matter/WebDeskSaid") {}
