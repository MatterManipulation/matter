import { MATTER_TOOLS } from "./matter-names.ts";

/** What Matter is and where to start. */
const START = `Matter is the person's workspace of quarks, small apps they use and you call. Start with ${MATTER_TOOLS.windows} or ${MATTER_TOOLS.quarks}`;

/** What an agent's client puts in its context when it connects to Matter,
 * and what Matter tells its own agents when a conversation taken up again
 * heard another: only what changes an agent's first move, in a few hundred
 * bytes. Everything else is said once, where it applies: a tool's
 * description, a failure's guidance, the guide, or a quark's skill. Every
 * engine loads a quark's skills natively; an outside agent reads them on
 * demand (`matter_skill`). */
export const MATTER_INSTRUCTIONS = `${START}; do a quark's work with its tools, after reading its skill (${MATTER_TOOLS.skill}). Allowed actions, confirmations and Settings are the person's. Name things, never IDs; "my terminal" or "my browser" is that quark. Ongoing work: their quark that fits, else a new one; timed work, a schedule; watching for news, a check (both ${MATTER_TOOLS.scheduleSet}), on Claude and Codex over connectors too. Link quarks' items (${MATTER_TOOLS.gluons}) only on their yes. Read ${MATTER_TOOLS.quarkGuide} before building a quark or theme. Opening Matter from their phone or another computer: ${MATTER_TOOLS.remoteAccess}; computers it reaches: ${MATTER_TOOLS.computers}.`;

/** All an engine that cuts or repeats a server's instructions gets of them
 * from the endpoint (`BRIEF_HEADER`). */
export const MATTER_BRIEF = `${START}.`;
