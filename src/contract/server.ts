import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { Problem } from "../sdk/errors.ts";

/**
 * What the server is started with, all data, read once as the shell starts:
 * the home; Matter's own folder (the checkout under pnpm dev, the packaged
 * app's, or a version downloaded into the home, which hold the same layout);
 * the program Matter's processes run on (Electron's binary, as Node);
 * whether this is a development run, whose dev commands the server acts on;
 * the system's locale, which a schedule's clock reads; and of the
 * loader what is data. The loader's checks stay in the shell: what the
 * server needs of the release keys is a call of the desk (`update.verify`).
 */
export const serverStartSchema = Schema.Struct({
  home: Schema.String,
  root: Schema.String,
  node: Schema.String,
  development: Schema.Boolean,
  locale: Schema.String,
  /** Whether this server was started by Matter's shell under a loader: only
   * then may it restore a home from a pending migration. */
  shell: Schema.Boolean,
  /** Whether this app switches versions (packaged, and built with its release
   * keys), the version of the code running, and for an app that switches the
   * Electron major a version must be built for, its loader's version
   * (`LOADER_VERSION`, the installed app's), and whether this start is a
   * try of a downloaded version, which the loader falls back from. One that doesn't, a server
   * started from a terminal among them, says whether its version is a
   * release's (`released`): a development run's or a checkout's is the hour
   * it started. One that switches always runs a release. */
  loader: Schema.Union([
    Schema.Struct({
      updates: Schema.Literal(true),
      version: Schema.String,
      electron: Schema.Int,
      loaderVersion: Schema.Int,
      trying: Schema.Boolean,
    }),
    Schema.Struct({
      updates: Schema.Literal(false),
      version: Schema.String,
      released: Schema.Boolean,
    }),
  ]),
});
export type ServerStart = typeof serverStartSchema.Type;

/** Where the shell reaches the server once it listens: the door's port, the
 * ticket that lets its desk in once, the start-up secret its `app://`
 * handler forwards with, and the views' credential. */
export interface DoorReach {
  readonly port: number;
  readonly deskTicket: string;
  readonly secret: Redacted.Redacted<string>;
  /** The credential the listener of views of other computers' `localhost`
   * takes (`LoopbackProxy`), which the shell answers its sign-in ask with. */
  readonly loopback: Redacted.Redacted<string>;
}

/** What the server's program says on the channel of the shell that forked it:
 * optionally `restoring` before it opens stores while putting a home back from
 * a failed migration's snapshot, then once either `listening` (with where the
 * shell reaches it, the secrets in the clear only on this channel) or `failed`
 * (why it couldn't start, after which it exits 1). Its start values were its
 * one argument. */
export type ServerSaid =
  | { readonly type: "restoring" }
  | {
      readonly type: "listening";
      readonly port: number;
      readonly deskTicket: string;
      readonly secret: string;
      readonly loopback: string;
    }
  | { readonly type: "failed"; readonly problem: Problem };
