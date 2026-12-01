import { createContext, useContext } from "react";

/**
 * Whether the computer what is drawn here is of is away: its connection gone,
 * its last drawing kept. What the person types stays theirs and editable;
 * what would answer or send waits (a card's answers, the box's Send) until
 * that computer is back, and anything asked of it meanwhile is refused at
 * once. Matter's page says it for each computer's windows (`ComputerScope`);
 * outside Matter's page nothing is away.
 */
export const ComputerAwayContext = createContext(false);

/** Whether this conversation's computer is away (`ComputerAwayContext`). */
export const useComputerAway = (): boolean => useContext(ComputerAwayContext);
