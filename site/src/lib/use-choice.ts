import { useEffect, useState } from "react";
import { type Choice, currentChoice, onChoice } from "./choice.ts";

/** The visitor's theme and font, kept current. An island the page builds
 * starts empty, so what was built and what hydrates agree; one that only
 * runs in the browser (`client:only`) starts on the choice itself. */
export function useChoice({ built = true } = {}): Choice {
  const [choice, setChoice] = useState<Choice>(() =>
    built ? { theme: "", font: "" } : currentChoice(),
  );
  useEffect(() => {
    setChoice(currentChoice());
    return onChoice(() => setChoice(currentChoice()));
  }, []);
  return choice;
}
