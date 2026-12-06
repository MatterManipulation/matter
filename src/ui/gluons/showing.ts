// Where a held gluon stands, as its row draws it: a type of the kit's, kept
// apart from the gluons' host (`host.ts`), which is Matter's page's.

/** Where a gluon stands, as its row says it: the owner's words while it
 * describes it, else why it can't. */
export type GluonShowing =
  /** Asked, not answered yet: the saved title shows at once. */
  | { state: "opening" }
  /** `newer`: the ID of the item of its kind its owner says supersedes it. */
  | { state: "live"; title: string; status?: string; needsYou: boolean; newer?: string }
  /** Its owner confirmed it no longer exists. */
  | { state: "gone" }
  /** Its owner couldn't tell now, with what it said to do: the person may ask again. */
  | { state: "failed"; message: string; guidance?: string }
  /** Matter couldn't watch it, with what to do. */
  | { state: "unwatched"; message: string; guidance?: string }
  /** Its quark is turned off: the person may turn it on. */
  | { state: "off" }
  /** Its quark isn't installed any more, or not this installation of it. */
  | { state: "removed" }
  /** Its quark is starting, or stopping on its way to starting again, or
   * this Matter builds it again: its box waits in its place. */
  | { state: "waiting"; text: string }
  /** Its quark is on but can't run now: it stopped, failed or can't run as built. */
  | { state: "down"; text: string };
