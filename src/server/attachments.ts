import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { Home } from "../home/home.ts";
import {
  ATTACHMENT_MAX_BYTES,
  type Attachment,
  type AttachResult,
  tooLarge,
} from "../sdk/attachments.ts";
import { attachmentName, attachmentSchema } from "../sdk/attachments-schema.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { fileCause, removeTree, replace, syncFolder, writeWhole } from "../sdk/files.ts";
import { rasterType } from "../sdk/images.ts";
import { withoutKey } from "../without-key.ts";

/** A file's own name made one safe path segment, its extension kept so the
 * agent's tools know what it is, and plain enough to type: any space as a
 * plain one (macOS puts a narrow one before "AM" in a screenshot's name) and
 * no invisible characters. */
export function safeName(name: string): string {
  const base = (name.normalize("NFC").split(/[/\\]/).pop() ?? "")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\p{Zs}/gu, " ")
    .replace(/^[.\s]+/, "");
  const extension = extname(base).slice(0, 16);
  const kept = base.length > 120 ? `${base.slice(0, 120 - extension.length)}${extension}` : base;
  return Schema.is(attachmentName)(kept) ? kept : "attachment";
}

/** What a file is, by its name: what the engine is told to expect. */
const TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".zip": "application/zip",
  ".svg": "image/svg+xml",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const typeOf = (name: string) => TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";

/** Beside each copy, its record as made. No attachment's name starts with a dot. */
const RECORD = ".record.json";

class AttachmentRepeated extends matterFailure<AttachmentRepeated>()("ATTACHMENT_REPEATED", {
  message: "The same attachment is in this message twice",
  guidance: "Send each attachment once.",
}) {}
class AttachmentNotFound extends matterFailure<AttachmentNotFound>()("ATTACHMENT_NOT_FOUND", {
  fields: { file: Schema.String },
  message: ({ file }) => `Matter has no copy of ${file}`,
  guidance: "Attach it again, then send.",
}) {}

/** A kept copy's place, by its ID and name; nothing for anything else. */
function keptAt(root: string, id: string, name: string): string | undefined {
  const record = Schema.decodeUnknownResult(
    Schema.Struct({ id: attachmentSchema.fields.id, name: attachmentSchema.fields.name }),
    { onExcessProperty: "error" },
  )({ id, name });
  return Result.isSuccess(record) ? join(root, record.success.id, record.success.name) : undefined;
}

/** Whether Matter keeps `attachment`: its record beside the copy is
 * `record`, and the copy is there at the size it says. */
const keptAs = (root: string, attachment: Attachment, record: string) =>
  Effect.gen(function* () {
    const path = keptAt(root, attachment.id, attachment.name);
    if (!path) return false;
    const [kept, copy] = yield* Effect.all(
      [readIfThere(() => readFile(join(dirname(path), RECORD), "utf8")), fileAt(path)],
      { concurrency: 2 },
    );
    return kept === record && copy?.size === attachment.size;
  });

/** What a read of a file found, or nothing where it couldn't read one. */
const readIfThere = <A>(read: () => Promise<A>) =>
  Effect.map(Effect.option(Effect.tryPromise(read)), Option.getOrUndefined);
/** The file at `path`, or nothing where none is. */
const fileAt = (path: string) =>
  Effect.map(
    readIfThere(() => stat(path)),
    (found) => (found?.isFile() ? found : undefined),
  );

/** The records of copies this run made and has sent, each as made. */
interface Records {
  /** Made this run and not yet sent. */
  readonly made: ReadonlyMap<string, string>;
  /** Sent this run: sending one again (a message that didn't go, sent again)
   * keeps it as it is. */
  readonly sent: ReadonlyMap<string, string>;
}

/**
 * Main's copies of what the person attaches to a message for Matter's agent.
 * A copy is made when it is attached, so the agent reads what was attached
 * even if the original changes: at `pending/<id>/<name>` until the message is
 * sent, then at `<id>/<name>`, kept with the conversation. Pending copies are
 * cleared as Matter starts. Each copy's record is kept beside it, so only
 * records of copies Matter has go, exactly as made: one kept before Matter
 * last started too (a message a quark held while Matter restarted). Any
 * other, or one changed since, is refused.
 */
export class Attachments extends Context.Service<
  Attachments,
  {
    readonly attach: (name: string, bytes: Uint8Array) => Effect.Effect<AttachResult>;
    /** Sending: every record is one this run made, unchanged, and its copy
     * moves to be kept; one kept already, as the record says, stays kept. One
     * that is neither, or one named twice, refuses the whole message, before
     * any moves. Sends commit one at a time, so two never move the same copy. */
    readonly commit: (
      attachments: readonly Attachment[],
    ) => Effect.Effect<void, AttachmentRepeated | AttachmentNotFound>;
    /** An attachment's copy where it is now, by its ID and name: waiting for
     * its message while that isn't sent, kept after. One address serves and
     * opens it either way, so no reader has to know whether a message went. */
    readonly copy: (id: string, name: string) => Effect.Effect<string | undefined>;
  }
>()("@matter/Attachments") {
  static readonly layer: Layer.Layer<Attachments, never, Home> = Layer.effect(
    Attachments,
    Effect.gen(function* () {
      const root = join((yield* Home).path, "agent", "attachments");
      const pending = join(root, "pending");
      // What was attached and never sent goes as Matter starts.
      yield* removeTree(pending).pipe(Effect.catch((failure) => Effect.die(fileCause(failure))));
      const records = yield* Ref.make<Records>({ made: new Map(), sent: new Map() });
      const commits = yield* Semaphore.make(1);
      return Attachments.of({
        attach: attaching(pending, records),
        commit: (attachments) =>
          commits.withPermit(committing(root, pending, records, attachments)),
        copy: Effect.fn("Attachments.copy")(function* (id: string, name: string) {
          const made = (yield* Ref.get(records)).made.get(id);
          // Its own record, made by `JSON.stringify` of a decoded attachment: it parses.
          // @effect-diagnostics-next-line globalJsonInEffect:off
          if (made && (JSON.parse(made) as Attachment).name === name)
            return join(pending, id, name);
          const path = keptAt(root, id, name);
          if (!path) return undefined;
          return (yield* fileAt(path)) ? path : undefined;
        }),
      });
    }),
  );
}

/** A copy made at `pending/<id>/<name>`, its record beside it. */
const attaching = (pending: string, records: Ref.Ref<Records>) =>
  Effect.fn("Attachments.attach")(function* (name: string, bytes: Uint8Array) {
    const safe = safeName(name);
    if (bytes.byteLength > ATTACHMENT_MAX_BYTES)
      return { ok: false as const, name: safe, message: tooLarge(safe) };
    const image = rasterType(bytes);
    // Made here from what was checked above: one that doesn't fit is Matter's bug.
    const attachment = yield* Schema.decodeUnknownEffect(attachmentSchema, {
      onExcessProperty: "error",
    })({
      id: randomUUID(),
      name: safe,
      kind: image ? "image" : "file",
      type: image ?? typeOf(safe),
      size: bytes.byteLength,
    }).pipe(Effect.orDie);
    const folder = join(pending, attachment.id);
    yield* Effect.promise(() => mkdir(folder, { recursive: true, mode: 0o700 }));
    // Flush the payload bytes before writing `.record.json` so a record can
    // never survive on disk ahead of its file, then flush the folder.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    const record = JSON.stringify(attachment);
    yield* writeWhole(join(folder, attachment.name), bytes, { mode: 0o600, sync: true }).pipe(
      Effect.andThen(writeWhole(join(folder, RECORD), record, { mode: 0o600, sync: true })),
      Effect.andThen(syncFolder(folder)),
      Effect.catch((failure) => Effect.die(fileCause(failure))),
    );
    yield* Ref.update(records, ({ made, sent }) => ({
      made: new Map(made).set(attachment.id, record),
      sent,
    }));
    return { ok: true as const, attachment };
  });

/** The copies to move of a message, once each is known to be Matter's. */
const toMove = (root: string, records: Ref.Ref<Records>, attachments: readonly Attachment[]) =>
  Effect.gen(function* () {
    if (new Set(attachments.map(({ id }) => id)).size !== attachments.length)
      return yield* new AttachmentRepeated();
    const moving: Attachment[] = [];
    for (const attachment of attachments) {
      // Compared as its record is kept: a decoded attachment, plain data.
      // @effect-diagnostics-next-line globalJsonInEffect:off
      const record = JSON.stringify(attachment);
      const { made, sent } = yield* Ref.get(records);
      if (sent.get(attachment.id) === record) continue;
      if (made.get(attachment.id) === record) moving.push(attachment);
      else if (yield* keptAs(root, attachment, record))
        yield* Ref.update(records, (now) => ({
          ...now,
          sent: new Map(now.sent).set(attachment.id, record),
        }));
      else return yield* new AttachmentNotFound({ file: attachment.name });
    }
    return moving;
  });

/** A message's copies moved to be kept, after every one is known to be Matter's. */
const committing = (
  root: string,
  pending: string,
  records: Ref.Ref<Records>,
  attachments: readonly Attachment[],
) =>
  Effect.gen(function* () {
    const moving = yield* toMove(root, records, attachments);
    yield* Effect.promise(() => mkdir(root, { recursive: true, mode: 0o700 }));
    for (const attachment of moving) {
      yield* replace(join(pending, attachment.id), join(root, attachment.id)).pipe(
        Effect.andThen(syncFolder(root)),
        Effect.catch((failure) => Effect.die(fileCause(failure))),
      );
      yield* Ref.update(records, ({ made, sent }) => ({
        made: withoutKey(made, attachment.id),
        sent: new Map(sent).set(attachment.id, JSON.stringify(attachment)),
      }));
    }
  });
