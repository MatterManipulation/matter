/** A command an engine offers the person, typed after `/`, as it advertised it. */
export interface Command {
  name: string;
  description?: string;
  hint?: string;
  /** A skill, and where its engine reads one in a message: as the message's
   * leading `/name` (Claude), or as `$name` anywhere in it (Codex). */
  skill?: "leading" | "anywhere";
}
