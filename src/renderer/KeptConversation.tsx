import { useAtomValue } from "@effect/atom-react/Hooks";
import { relativeTime, useNow } from "@matter/ui";
import {
  AwayConversationView,
  KeptConversationView,
  type KeptJournal,
  type KeptPreferences,
  type WindowLocation,
} from "@matter/ui/host";
import { useMemo, useSyncExternalStore } from "react";
import type { ConversationTarget } from "../sdk/conversations.ts";
import { failureError } from "../sdk/errors.ts";
import { preference, toolCallsShown } from "../sdk/preferences.ts";
import { AwayWindow, usePresented } from "./AwayWindow.tsx";
import { commandKey } from "./command-key.ts";
import { personAtom } from "./shell/person.ts";
import { viewPreferencesAtom } from "./shell/preferences.ts";
import { deviceAtom } from "./shell/registry.tsx";

const MATTER: ConversationTarget = { kind: "matter" };
const noChanges = () => () => {};

/**
 * A window of `computer` that its computer hasn't answered for in this run of
 * the app, or that is away: the conversation it drew last, as the phone kept
 * it, where it kept one (Matter's agent's in Matter's own window, a quark's
 * in a window still at the place it drew it at); else where that computer
 * stands (`AwayWindow`).
 */
export function KeptOrAway({
  computer,
  window,
  location,
}: {
  computer: string;
  window: string;
  location?: WindowLocation | null | undefined;
}) {
  const kept = useAtomValue(deviceAtom)?.kept;
  const shown = useSyncExternalStore(kept?.subscribe ?? noChanges, () =>
    !kept
      ? undefined
      : window === "conversation"
        ? kept.of(computer).read(MATTER)
        : location && kept.inWindow(computer, window, location),
  );
  return shown ? (
    <KeptConversation computer={computer} kept={shown} />
  ) : window === "conversation" ? (
    <AwayConversation computer={computer} />
  ) : (
    <AwayWindow computer={computer} />
  );
}

function useKeptPreferences(computer: string): KeptPreferences {
  const platform = useAtomValue(deviceAtom)?.platform;
  const view = useAtomValue(viewPreferencesAtom);
  const person = useAtomValue(personAtom(computer));
  return useMemo(() => {
    const shown = view ?? {};
    return {
      ...(platform
        ? { send: { key: preference(shown, "send"), command: commandKey(platform).held } }
        : {}),
      timeFormat: preference(shown, "timeFormat"),
      toolCalls: toolCallsShown(shown, person),
      wrapCode: preference(shown, "wrapCode"),
    };
  }, [platform, view, person]);
}

function AwayConversation({ computer }: { computer: string }) {
  const presented = usePresented(computer);
  const name = presented?.name ?? "its computer";
  const now = useNow();
  const preferences = useKeptPreferences(computer);
  return (
    <AwayConversationView
      computer={computer}
      computerName={name}
      empty={<AwayWindow computer={computer} />}
      now={now}
      preferences={preferences}
    />
  );
}

/** Matter's conversation of `computer` as the phone kept it, if it kept it. */
export function useKeptMatter(computer: string | undefined): KeptJournal | undefined {
  const kept = useAtomValue(deviceAtom)?.kept;
  return useSyncExternalStore(kept?.subscribe ?? noChanges, () =>
    kept && computer !== undefined ? kept.of(computer).read(MATTER) : undefined,
  );
}

/** An attachment asked for from what was kept: it is on its computer. */
const NOT_HERE = (name: string) => ({
  code: "COMPUTER_AWAY",
  message: `This opens once ${name} answers.`,
});

/**
 * A conversation as the phone kept it, in a window whose computer hasn't
 * answered in this run of the app, or is away: what was said, to scroll and
 * read at the place the person left it, with a quiet caption at the foot
 * saying when it was kept. Where the computer stands and Try now live in the
 * window's chrome (`WindowPill` / header).
 */
export function KeptConversation({
  computer,
  kept,
  line = true,
}: {
  computer: string;
  kept: KeptJournal;
  /** Quiet caption + composer backed by the existing outbox while away: none
   * while that computer is connected and only its first read is on its way. */
  line?: boolean;
}) {
  const device = useAtomValue(deviceAtom);
  const presented = usePresented(computer);
  const name = presented?.name ?? "its computer";
  const now = useNow();
  const preferences = useKeptPreferences(computer);
  return (
    <div className="conversation-window kept-conversation">
      <KeptConversationView
        computer={computer}
        computerName={name}
        kept={kept}
        caption={line ? `Kept ${relativeTime(kept.at, now)}` : undefined}
        now={now}
        preferences={preferences}
        onOpenLink={(url) => device?.openExternal(url)}
        onOpenAttachment={() => {
          throw failureError(NOT_HERE(name));
        }}
      />
    </div>
  );
}
