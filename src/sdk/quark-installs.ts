import { isAbsolute } from "node:path";
import * as Schema from "effect/Schema";
import { stripObject } from "./build/strip-object.ts";
import { repositoryFolderSchema } from "./marketplace-schema.ts";
import { codedFailureSchema } from "./problems-schema.ts";

/** A build and its npm install can take minutes; the tool call waits for both,
 * and for a Git source's fetch. The time the person takes to answer a review
 * is never counted. */
export const QUARK_INSTALL_MS = 660_000;

/** Schemes whose URL's user name is the SSH login, never a secret. */
const SSH_SCHEMES = ["ssh:", "git+ssh:", "ssh+git:"];
const URL_SCHEMES = ["https:", "http:", "git:", "file:", ...SSH_SCHEMES];

/** A secret in a URL: a password, or a user name anywhere but SSH, which an
 * HTTPS host may take as a token. */
function carriesCredential(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  return url.password !== "" || (url.username !== "" && !SSH_SCHEMES.includes(url.protocol));
}

const NOT_A_REMOTE = "Not a Git URL: give an https or ssh URL, user@host:path, or an absolute path";

/** Why `raw` isn't a remote Matter takes, or nothing when it is one: a URL
 * of a scheme above, SSH's `user@host:path`, or an absolute path, as
 * `absolute` reads one on this system. */
export function gitRemoteRefusal(
  raw: string,
  absolute: (path: string) => boolean = isAbsolute,
): string | undefined {
  // Never an option to Git, nor a line of its own in what Git prints.
  if (raw.startsWith("-") || /\p{Cc}/u.test(raw)) return "Not a Git URL";
  // A repository on this computer, by the path the person chose: taken
  // exactly, whatever its names hold. Git reads a path as nothing else.
  if (absolute(raw)) return undefined;
  if (/\s/u.test(raw)) return "Not a Git URL";
  // Git's `transport::address` is no remote of these: its address means what
  // the transport says, so a token in it can't be seen. An IPv6 host, in
  // brackets, may hold "::" of its own.
  const named =
    !raw.replace(/\[[^\]]*\]/g, "").includes("::") &&
    (URL.canParse(raw)
      ? URL_SCHEMES.includes(new URL(raw).protocol)
      : /^(?:[^@/:]+@)?[^@/:]+:/.test(raw));
  if (!named) return NOT_A_REMOTE;
  if (carriesCredential(raw))
    return "The URL is saved as written, so it can't carry a password or token, nor a user name outside SSH: leave them out and sign in through Git's credential helper, or use SSH";
  if (/[?#]/.test(raw))
    return "The URL is saved as written, so it can't carry a query or a fragment (? or #): leave them out";
  return undefined;
}

/** A branch, tag or commit as a Git source names it: word characters, dots,
 * slashes and dashes, not starting with a dash. Its JSON Schema is read by
 * every engine, so it holds no lookaround or backreference, which Go's RE2
 * (Antigravity's) refuses. */
export const GIT_REF_PATTERN = /^[\w./][\w./-]*$/;

const gitUrlSchema = Schema.String.check(Schema.isMinCodePoints(1))
  .check(Schema.isMaxCodePoints(2048))
  .check(Schema.makeFilter((url) => gitRemoteRefusal(url)));

/** A branch, tag or commit, its checks on `base`. Its description goes on
 * `base`: one given after a check of its own (`makeFilter`) is left out of
 * the JSON Schema an agent reads. */
const gitRef = (base: Schema.String = Schema.String) =>
  base
    .check(Schema.isMinCodePoints(1))
    .check(Schema.isMaxCodePoints(255))
    .check(Schema.isPattern(GIT_REF_PATTERN, { message: "Not a branch, tag or commit" }))
    .check(
      Schema.makeFilter((ref) => !ref.includes("..") && !ref.endsWith("/"), {
        message: "Not a branch, tag or commit",
      }),
    );
const gitRefSchema = gitRef();

/** A Git source as a person or an agent writes it, taken exactly as written.
 * `ref` defaults to the repository's default branch, `path` to its root.
 * `list` names the marketplace list that pinned this commit, when installing
 * from one. */
export const gitSourceInputSchema = Schema.Struct({
  url: gitUrlSchema.annotate({
    description: "An https or ssh URL, user@host:path, or an absolute path.",
  }),
  ref: Schema.optionalKey(gitRefSchema).annotate({
    description: "A branch or tag; the default branch if omitted.",
  }),
  path: Schema.optionalKey(repositoryFolderSchema).annotate({
    description: "The quark's folder in the repository.",
  }),
  list: Schema.optionalKey(
    Schema.Struct({
      url: gitUrlSchema,
      ref: Schema.optionalKey(gitRefSchema),
    }),
  ).annotate({
    description: "The list that pinned it, when from one.",
  }),
});
export type GitSourceInput = typeof gitSourceInputSchema.Type;

const replaceInput = Schema.optionalKey(Schema.Boolean).annotate({
  description:
    "Take over its ID once the person accepts, from another source or a removed quark: data and keys stay, allowed actions start off. The person's own version of a marketplace quark keeps those it still declares by the same title.",
});

/** A Git source the person reviews before installation. Its `ref` says
 * what a marketplace list's pin takes (`gitSourceInput`), so an agent knows
 * before the install refuses. */
export const quarkInstallInputSchema = Schema.Struct({
  ...gitSourceInputSchema.fields,
  ref: Schema.optionalKey(
    gitRef(
      Schema.String.annotate({
        description:
          "A branch, tag or commit; the default branch if omitted. With `list`, the full commit hash the list pinned; none for Matter's own quarks.",
      }),
    ),
  ),
  replace: replaceInput,
});

/** A local source folder, built by Matter. */
export const quarkInstallFolderInputSchema = Schema.Struct({
  folder: Schema.String.check(Schema.isMinCodePoints(1))
    .check(Schema.makeFilter(isAbsolute, { message: "must be an absolute path" }))
    .annotate({ description: "The quark's source folder, an absolute path." }),
  replace: replaceInput,
  upstream: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)),
  ).annotate({
    description:
      "The original's update commit brought into this folder (matter_quark_upstream); omit replace.",
  }),
}).check(
  Schema.makeFilter(({ upstream, replace }) => upstream === undefined || !replace, {
    message: "upstream goes with a changed quark's own folder, without replace",
  }),
);

/** The two tool boundaries pass one source to the install owner. */
export type QuarkInstallRequest =
  | (Omit<typeof quarkInstallFolderInputSchema.Type, "replace"> & { replace: boolean })
  | { git: GitSourceInput; replace: boolean };
export const quarkInstallReplySchema = Schema.Union([
  stripObject(
    Schema.Struct({
      ok: Schema.Literal(true),
      /** The installed quark, once it runs or once it needs every quark to start again. */
      quark: stripObject(
        Schema.Struct({
          id: Schema.String,
          title: Schema.String,
          version: Schema.String,
          source: Schema.Unknown,
          views: Schema.Record(
            Schema.String,
            stripObject(
              Schema.Struct({
                title: Schema.String,
                params: Schema.Record(Schema.String, Schema.Unknown),
              }),
            ),
          ),
          /** Its agent tools' names. */
          tools: Schema.mutable(Schema.Array(Schema.String)),
          running: Schema.Boolean,
          /** Why it doesn't run (turned off, or waiting for the quarks to
           * restart), why nothing started again, and, after a replacement,
           * which of its allowed actions stay on. */
          guidance: Schema.optional(Schema.String),
          /** The quarks built against what it offered before, which no longer fit it. */
          rebuild: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
        }),
      ),
    }),
  ),
  codedFailureSchema,
]);
export type QuarkInstallReply = typeof quarkInstallReplySchema.Type;

/** What an agent asks to remove: an installed quark, by its ID. */
export const quarkRemoveInputSchema = Schema.Struct({
  quark: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "The installed quark's ID.",
  }),
});
export type QuarkRemoveRequest = typeof quarkRemoveInputSchema.Type;
/** The person confirms a removal in Matter's own dialog, however long they
 * take; the change after it has this long. */
export const QUARK_REMOVE_MS = 30_000;
/** `guidance` says why a removed quark still runs: it waits for the quarks to restart. */
export const quarkRemoveReplySchema = Schema.Union([
  stripObject(Schema.Struct({ ok: Schema.Literal(true), removed: Schema.String })),
  codedFailureSchema,
]);
export type QuarkRemoveReply = typeof quarkRemoveReplySchema.Type;

/** What an agent asks to turn on or off: an installed quark, by its ID. */
export const quarkSwitchInputSchema = Schema.Struct({
  quark: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "The installed quark's ID.",
  }),
  on: Schema.Boolean,
});
/** The ask as it reaches main: `agentOf`, the installation whose agent
 * asks, read from the caller, never from its input. */
export type QuarkSwitchRequest = typeof quarkSwitchInputSchema.Type & { agentOf?: string };
export const quarkSwitchReplySchema = Schema.Union([
  stripObject(Schema.Struct({ ok: Schema.Literal(true), on: Schema.Boolean })),
  codedFailureSchema,
]);
export type QuarkSwitchReply = typeof quarkSwitchReplySchema.Type;

/** What an agent asks to start again: a quark that failed, by its ID. */
export const quarkRestartInputSchema = Schema.Struct({
  quark: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "The failed quark's ID.",
  }),
});
export type QuarkRestartRequest = typeof quarkRestartInputSchema.Type;
/** How the quark stands once its start ended: `problem`, why it doesn't run. */
export const quarkRestartReplySchema = Schema.Union([
  stripObject(
    Schema.Struct({
      ok: Schema.Literal(true),
      status: Schema.String,
      problem: Schema.optionalKey(Schema.String),
    }),
  ),
  codedFailureSchema,
]);
export type QuarkRestartReply = typeof quarkRestartReplySchema.Type;
