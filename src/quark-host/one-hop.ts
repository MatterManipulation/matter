import { ON_FIELD } from "../agent/subagents.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { type Caller, fromAnotherComputer } from "./callers.ts";

/** A call that came from another computer reaches no other computer: it
 * would be a hop on, to a computer only the one that added it may reach. */
class OneHop extends matterFailure<OneHop>()("COMPUTER_ONE_HOP", {
  message:
    "An agent working here for another computer can't reach a third computer: only the computer that added that one can.",
  guidance: "Work on this computer.",
}) {}

/**
 * The tools that reach another computer, by their declaration: those that
 * act on another computer whatever their input is. A tool whose input takes
 * a computer to act on joins them by the one shared declaration of that
 * input (X's half of agent links), never by a key's name: `on` is a
 * boolean of other tools (`matter_remote_access_set`, schedules).
 */
const ELSEWHERE: ReadonlySet<string> = new Set([
  // It asks each computer added here who it is, with this computer's
  // sessions: a third computer reached on another computer's word.
  MATTER_TOOLS.computers,
  MATTER_TOOLS.computerAdd,
  MATTER_TOOLS.computerRemove,
  MATTER_TOOLS.computerUpdate,
]);

/** The refusal for `caller`'s call of `tool` with `input`, when it came
 * from another computer (through the door, or a helper of a tree another
 * computer started here) and reaches another computer: `tool` always
 * does, or it takes the computer to act on by the one shared field
 * (`onComputerField`, which `takesOn` says it declares) and `input` names
 * one there. None otherwise. */
export const hopRefused = (
  caller: Caller,
  tool: string,
  input?: unknown,
  takesOn: (tool: string) => boolean = () => false,
): OneHop | undefined =>
  fromAnotherComputer(caller) && (ELSEWHERE.has(tool) || (takesOn(tool) && namesComputer(input)))
    ? new OneHop()
    : undefined;

/** Whether a call's input sets the shared field that takes a computer. */
const namesComputer = (input: unknown) =>
  typeof input === "object" &&
  input !== null &&
  (input as Record<string, unknown>)[ON_FIELD] !== undefined;
