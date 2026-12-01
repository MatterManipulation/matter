import { toast } from "sonner";
import type { ThemePalette } from "../../sdk/appearance.ts";
import { STAGE_MARK_WIDTH, type StreamInks } from "../nucleus-streams.ts";
import { Intro } from "./intro/Intro.tsx";
import { Onboarding } from "./Onboarding.tsx";
import type { useFirstOpen } from "./use-first-open.ts";

/**
 * The first open on screen: the intro while it plays, then the card of its
 * step, until it is done.
 */
export function FirstOpen({
  first: { firstOpen, onboarding, person, keepPerson, advanceFirstOpen },
  inks,
  palette,
  home,
  top,
  openExternal,
}: {
  first: ReturnType<typeof useFirstOpen>;
  /** The intro's inks, as a dark theme's. */
  inks: StreamInks;
  palette: ThemePalette;
  /** Where the mark rests in the title row, the intro's home. */
  home: { x: number; y: number };
  /** How far below the top the card hangs from the mark. */
  top: number;
  openExternal(url: string): void;
}) {
  return (
    <>
      {firstOpen.introPlaying && (
        <Intro
          inks={inks}
          palette={palette}
          markWidth={STAGE_MARK_WIDTH}
          home={home}
          onName={(name) => {
            const named = { ...person, name };
            void keepPerson(named).then((failed) => {
              if (failed) toast.error(`Your name was not saved: ${failed.message}`);
            });
          }}
          onHandOff={firstOpen.showMark}
          onCard={advanceFirstOpen}
          onEnd={firstOpen.introEnded}
        />
      )}
      {onboarding.step !== "done" && !(onboarding.step === "intro" && firstOpen.introPlaying) && (
        <Onboarding
          onAdvance={advanceFirstOpen}
          top={top}
          openExternal={openExternal}
          onPreparing={firstOpen.setPreparing}
        />
      )}
    </>
  );
}
