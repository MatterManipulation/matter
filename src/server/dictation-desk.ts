// The shell's half of dictation, as the server's half reaches it over the
// desk's connection. Its calls and events are the desk's table's
// (`DESK.calls.dictation`, `src/contract/desk.ts`); nothing here may reach Electron.
import * as Context from "effect/Context";
import type * as Stream from "effect/Stream";
import type { DeskService } from "../contract/desk.ts";
import type { DictationEvent } from "../contract/desk-dictation.ts";
import type { DeskGone } from "../door/desk.ts";

/** The shell's half, as the server's half reaches it: the table's calls,
 * and the shell's events, each once, in order. */
export class DictationDesk extends Context.Service<
  DictationDesk,
  DeskService<"dictation", DeskGone> & { readonly events: Stream.Stream<DictationEvent> }
>()("@matter/DictationDesk") {}
