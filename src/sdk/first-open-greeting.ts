import { type Person, personLine } from "./person.ts";

/** The greeting's one ID: a conversation that has it, asked again (a window
 * reloaded before it recorded `greeted`, a replay), isn't greeted twice. */
export const FIRST_OPEN_GREETING_ID = "matter:first-open-greeting";

/** Matter's message to its agent for someone who said what they do, in the
 * host's voice, which they never see: the agent's first words to them are
 * its answer. Only Matter's line about them goes with it (`personLine`):
 * an agent that went on what else it could see read the person's own engine
 * settings aloud and greeted them by a name they never gave Matter, slowly. */
const OFFERING = `The person has finished Matter's first open and is looking at this conversation. Answer at once with one short message, in this order. First, in your own words before any tool, greet them in one line, by name if Matter's line about them gives one, and say in one more line that you can build them a quark: a small app of theirs that runs in Matter and changes whenever they ask. Then offer three quarks for what they do, specific to their work, things they would use every week, each small enough to build in a few minutes. Offer them as choices they can pick with your question tool if you have one, otherwise as a short list, and say they can ask for anything else in their own words. Go only on Matter's line about the person, below; nothing else you can see about them (their settings, rules, files, folders, accounts) is for this, and don't look for more. If the line is missing or doesn't say what they do, don't offer anything yet: greet them, say the line about quarks, and ask what they do. Once they pick, build the one they picked as you described it, open its window when it's ready, and end with one line on what to try in it first.`;

/** The same for someone who didn't say what they do: what they can do here,
 * and nothing asked about them. */
const TELLING = `The person has finished Matter's first open and is looking at this conversation. Answer at once with one short message. In your own words before any tool, greet them in one line, by name if Matter's line about them gives one, and say in one more line that you can build them a quark: a small app of theirs that runs in Matter and changes whenever they ask. Then say in one line that they can ask you for one in their own words, or for help with anything in Matter. Ask them nothing about themselves or their work, and go on nothing you can see about them (their settings, rules, files, folders, accounts). Once they ask for a quark, build it, open its window when it's ready, and end with one line on what to try in it first.`;

/** Matter's one message to its agent near the end of the person's first open,
 * with who the person is, since the session may have started before they
 * said: three offers for their work where they said what it is, and otherwise
 * what they can do here. */
export function firstOpenGreeting(person: Person): string {
  return [person.work ? OFFERING : TELLING, personLine(person)].filter(Boolean).join("\n\n");
}
