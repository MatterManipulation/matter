import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent, useState } from "react";
import type { SkillDocument, SkillSource, SkillsBridge } from "../../contract/skills.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { windowStore } from "../../ui/conversation/window-store.ts";

// A single pending edit per computer, skill and file. A successful save
// or an explicit discard removes it. No saved versions are kept.
const pending = windowStore(
  "matter:ui:skill-draft:",
  Schema.Struct({
    content: Schema.String,
    description: Schema.optional(Schema.String),
    revision: Schema.String,
    at: Schema.Number,
  }),
  20,
);

function storage() {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** One writer for the file that's open. An edit during a save waits for the
 * revision that save returns. If the file changed elsewhere the draft stays
 * on screen and the person chooses whether to discard it. */
export function useSkillDraft(
  initial: SkillDocument,
  key: string | undefined,
  skills: Pick<SkillsBridge, "file" | "save">,
  source: SkillSource,
  path: string,
  onBusy: (busy: boolean) => void,
  onSaved: () => void,
) {
  const [state] = useState(() => {
    const kept = key ? pending.read(key, storage()) : undefined;
    const recovered =
      kept !== undefined &&
      (kept.content !== initial.content ||
        (kept.description ?? "") !== (initial.description ?? ""));
    // Retain the original revision so a change made while Matter was
    // closed still prevents a stale write, even on a manual retry.
    const saved = recovered ? { ...initial, revision: kept.revision } : initial;
    const draft = recovered
      ? { ...initial, content: kept.content, description: kept.description ?? "" }
      : initial;
    return {
      saved,
      draft,
      recovered,
      pending: undefined as Promise<boolean> | undefined,
      timer: undefined as ReturnType<typeof setTimeout> | undefined,
      failed: recovered,
      mounted: true,
    };
  });
  const [document, show] = useState(state.draft);
  const [busy, setBusy] = useState(state.recovered);
  const [problem, setProblem] = useState<Problem | undefined>(
    state.recovered
      ? { message: "This draft wasn’t saved.", guidance: "Check your changes before trying again." }
      : undefined,
  );
  function remember() {
    if (!key) return;
    const { content, description } = state.draft;
    pending.write(
      key,
      {
        content,
        ...(description !== undefined ? { description } : {}),
        revision: state.saved.revision,
        at: Date.now(),
      },
      storage(),
    );
  }
  function forget() {
    if (!key) return;
    try {
      pending.remove(key, storage());
    } catch {
      // A storage refusal must not turn a successful file write into a retry.
    }
  }
  useEffect(() => {
    // A watcher refreshed the clean file. Keep the editor mounted so the
    // save we just made doesn't cost the person their focus or undo stack.
    if (
      !state.pending &&
      state.saved === state.draft &&
      initial.revision !== state.saved.revision
    ) {
      state.saved = initial;
      state.draft = initial;
      show(initial);
    }
  }, [initial, state]);
  function mark(value: boolean) {
    if (!state.mounted) return;
    setBusy(value);
    onBusy(value);
  }
  async function write() {
    // Only the person's own open for writing.
    if (source.kind !== "personal") return false;
    try {
      while (state.saved !== state.draft) {
        const draft = state.draft;
        const result = await skills.save(
          source,
          path,
          state.saved.revision,
          draft.content,
          ...(draft.description === undefined || draft.description === state.saved.description
            ? []
            : [draft.description]),
        );
        state.saved = result;
        if (draft === state.draft) {
          state.draft = result;
          if (state.mounted) show(result);
          forget();
        } else remember();
      }
      mark(false);
      if (state.mounted) onSaved();
      return true;
    } catch (cause) {
      state.failed = true;
      if (state.mounted) setProblem(problemOf(cause));
      return false;
    }
  }
  function flush() {
    clearTimeout(state.timer);
    if (state.pending) return state.pending;
    if (state.saved === state.draft) return Promise.resolve(true);
    state.failed = false;
    if (state.mounted) setProblem(undefined);
    state.pending = write().finally(() => {
      state.pending = undefined;
    });
    return state.pending;
  }
  /** Saves the draft over a file that changed elsewhere, at the person's word. */
  async function keepMine() {
    try {
      const latest = await skills.file(source, path);
      if (!state.mounted || state.draft === state.saved) return false;
      state.saved = latest;
    } catch (cause) {
      if (state.mounted) setProblem(problemOf(cause));
      return false;
    }
    return flush();
  }
  function discard() {
    state.draft = state.saved;
    forget();
  }
  function change(next: SkillDocument) {
    state.draft = next;
    remember();
    show(next);
    mark(true);
    clearTimeout(state.timer);
    if (!state.failed && !state.pending) state.timer = setTimeout(flush, 650);
  }
  const savedAlready = useEffectEvent(forget);
  const saveOnLeave = useEffectEvent(flush);
  useEffect(() => {
    state.mounted = true;
    if (state.draft === state.saved) savedAlready();
    return () => {
      state.mounted = false;
      if (!state.failed) void saveOnLeave();
    };
  }, [state]);
  return { document, busy, problem, flush, keepMine, change, discard, recovered: state.recovered };
}
