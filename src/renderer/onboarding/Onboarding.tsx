import { useAtomValue } from "@effect/atom-react/Hooks";
import type { ReactNode } from "react";
import { useComputerId } from "../shell/connection.tsx";
import { onboardingAtom } from "../shell/onboarding.ts";
import { AgentCard } from "./AgentCard.tsx";
import { IntroStill } from "./intro/IntroStill.tsx";

/** A card hanging from the galaxy on a thread, glass like the windows. The
 * card stays as the steps go by; each step's words come in as a page of it. */
function Card({ top, page, children }: { top: number; page: string; children: ReactNode }) {
  return (
    <>
      <div className="onboarding-thread" style={{ height: top }} aria-hidden="true" />
      <section className="onboarding-card matter-glass" style={{ top }}>
        <div key={page} className="onboarding-page">
          {children}
        </div>
      </section>
    </>
  );
}

/** The first open's cards: the intro's still card where the intro can't play,
 * then the agent card, each going on as it ends, by Next or Later. */
export function Onboarding({
  onAdvance,
  top,
  openExternal,
  onPreparing,
}: {
  /** The card's step ends, by its Next or its Later. */
  onAdvance(): void;
  /** Where cards hang, below the galaxy. */
  top: number;
  openExternal(url: string): void;
  onPreparing(preparing: boolean): void;
}) {
  const { step } = useAtomValue(onboardingAtom(useComputerId()));
  if (step === "intro")
    return (
      <Card top={top} page={step}>
        <IntroStill onNext={onAdvance} />
      </Card>
    );
  return (
    <Card top={top} page={step}>
      <AgentCard
        openExternal={openExternal}
        onPreparing={onPreparing}
        onNext={onAdvance}
        onLater={onAdvance}
      />
    </Card>
  );
}
