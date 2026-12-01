/** What a request under way says once another computer's socket goes with
 * it (`didntAnswer`, `src/renderer/reach.ts`): it may have been done there.
 * A person's message sent so waits and goes again under its own ID once
 * that computer is back unless the journal holds it (`outbox.ts`). */
export const COMPUTER_DIDNT_ANSWER = "COMPUTER_DIDNT_ANSWER";

/** What a request made of a computer the page knows is away says
 * (`notSent`, `src/renderer/reach.ts`): it never left this page, so it was
 * surely not done there, and what the person sent goes back where they
 * wrote it. */
export const COMPUTER_AWAY = "COMPUTER_AWAY";
