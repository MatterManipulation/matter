import { Button } from "@matter/ui";
import { LINE, TITLE } from "./timeline.ts";

/** The intro, still: what the first open shows in its place where it can't play (reduced motion, or
 * no WebGL2), as a card's content: the word, the line under it, and Next. */
export function IntroStill({ onNext }: { onNext(): void }) {
  return (
    <>
      <h2 className="onboarding-title intro-still-name">{TITLE}</h2>
      <p className="onboarding-title intro-still-title">{LINE}</p>
      <div className="onboarding-actions">
        <Button variant="primary" autoFocus onClick={onNext}>
          Next
        </Button>
      </div>
    </>
  );
}
