import { useAtomValue } from "@effect/atom-react/Hooks";
import { useCallback, useState } from "react";
import { useComputerId } from "../shell/connection.tsx";
import {
  changeOnboardingAtom,
  type OnboardingChange,
  onboardingAtom,
} from "../shell/onboarding.ts";
import { useRequest } from "../shell/use-request.ts";
import { canPlayIntro } from "./intro/Intro.tsx";

/**
 * The first open of the computer it is drawn for: where it is, saved as each beat ends, so quitting part-way
 * resumes at that card; whether the intro plays (where it can't, its still
 * card shows at the intro's step), and whether the galaxy in the title bar
 * shows yet, which the intro shows once the person gives their name; whether its agent card is getting the
 * engine ready (the galaxy is then a black hole); and whether Matter has asked
 * its agent to greet the person after it.
 */
export function useOnboarding() {
  const computer = useComputerId();
  const record = useAtomValue(onboardingAtom(computer));
  const save = useRequest(changeOnboardingAtom(computer));
  const change = useCallback((change: OnboardingChange) => void save(change), [save]);
  const advance = useCallback(() => change({ advance: true }), [change]);
  const greeted = useCallback(() => change({ greeted: true }), [change]);
  const [preparing, setPreparing] = useState(false);
  // A first open plays the intro if this window can; otherwise its still card shows at that step.
  const [introPlaying, setIntroPlaying] = useState(() => record.step === "intro" && canPlayIntro());
  const [markHidden, setMarkHidden] = useState(introPlaying);
  /** The first open again, from its start. */
  const replay = () => {
    const plays = canPlayIntro();
    change({ replay: true });
    setIntroPlaying(plays);
    setMarkHidden(plays);
  };
  return {
    record,
    advance,
    greeted,
    preparing,
    setPreparing,
    introPlaying,
    introEnded: () => setIntroPlaying(false),
    markHidden,
    showMark: () => setMarkHidden(false),
    replay,
  };
}
