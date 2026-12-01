import { Button } from "@matter/ui";
import { LINE, SCRIPT, TITLE } from "./timeline.ts";

/** What the story says, without the particle it says it about: its first lines lean on one. */
const SAID = ["You're made of quarks.", ...SCRIPT.slice(2).map(({ line }) => line)];

/** The intro, still: what the first open shows in its place where it can't play (reduced motion, or
 * no WebGL2), as a card's content: the word, what the story says, what it ends on, and Next. */
export function IntroStill({ onNext }: { onNext(): void }) {
  return (
    <>
      <h2 className="onboarding-title intro-still-name">{TITLE}</h2>
      <div className="intro-still-lines">
        {SAID.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      <p className="onboarding-title intro-still-title">{LINE}</p>
      <div className="onboarding-actions">
        <Button variant="primary" autoFocus onClick={onNext}>
          Next
        </Button>
      </div>
    </>
  );
}
