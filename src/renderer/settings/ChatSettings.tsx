import { useAtomValue } from "@effect/atom-react/Hooks";
import {
  Button,
  MenuField,
  ProblemNotice,
  SettingRow,
  SettingsCard,
  Switch,
  useInHand,
} from "@matter/ui";
import { forgetConversationsOf } from "@matter/ui/host";
import { useContext, useSyncExternalStore } from "react";
import { TOOL_CALLS, type ToolCalls } from "../../sdk/agents.ts";
import { SEND_KEYS, type SendKey } from "../../sdk/chat.ts";
import type { Problem } from "../../sdk/errors.ts";
import { preference, toolCallsShown, withPreference } from "../../sdk/preferences.ts";
import type { CommandKey } from "../command-key.ts";
import type { PhoneKept } from "../kept-conversations.ts";
import { connectionsAtom, deviceAtom } from "../shell/registry.tsx";
import { Setting, SettingsStateContext } from "./Setting.tsx";

const TOOL_CALL_LABELS: Record<ToolCalls, string> = {
  showAll: "Show all",
  hideSuccessful: "Hide successful",
  hideAll: "Hide all",
  zen: "Answers only",
};

const TOOL_CALL_HELP: Record<ToolCalls, string> = {
  showAll: "Show every tool call and result.",
  hideSuccessful: "Hide routine completed calls.",
  hideAll: "Keep failures and approvals.",
  zen: "Hide thinking and routine calls.",
};

/** Settings → Chat: how every message box sends, and how much of agents'
 * work conversations show: unchosen, as Settings → You says (`codes`). */
export function ChatSettings({
  command,
  codes,
}: {
  command: CommandKey;
  codes?: boolean | undefined;
}) {
  const state = useContext(SettingsStateContext);
  const kept = useAtomValue(deviceAtom)?.kept;
  const hand = useInHand();
  if (!state) return null;
  const { values, apply } = state;
  const preferences = values.view ?? {};
  const sendLabels: Record<SendKey, string> = {
    enter: "Enter",
    "mod-enter-multiline": `${command.with("Enter")} for several lines`,
    "mod-enter": command.with("Enter"),
  };
  // The keys say what a keyboard does; where the pointer is a finger, Enter
  // never sends (`enterSends`), whatever is chosen here.
  const sendHelp: Record<SendKey, string> = {
    enter: "Shift+Enter starts a new line.",
    "mod-enter-multiline": "Enter sends a single line.",
    "mod-enter": "Enter starts a new line.",
  };
  // In the hand it is another device's matter, said in a line.
  const sending = hand
    ? "On a computer. Here the Send button sends."
    : `${sendHelp[preference(preferences, "send")]} On a phone or tablet, Return starts a new line and the Send button sends.`;
  return (
    <SettingsCard>
      <Setting id="send" description={sending}>
        {(name) => (
          <MenuField
            label={name}
            value={preference(preferences, "send")}
            options={SEND_KEYS.map((value) => ({ value, label: sendLabels[value] }))}
            onChange={(send) =>
              apply({ ...values, view: withPreference(preferences, "send", send) })
            }
          />
        )}
      </Setting>
      <Setting id="toolCalls">
        {(name) => (
          <MenuField
            label={name}
            value={toolCallsShown(preferences, codes === undefined ? {} : { codes })}
            options={TOOL_CALLS.map((value) => ({
              value,
              label: TOOL_CALL_LABELS[value],
              description: TOOL_CALL_HELP[value],
            }))}
            onChange={(toolCalls) =>
              apply({
                ...values,
                view: withPreference(preferences, "toolCalls", toolCalls),
              })
            }
          />
        )}
      </Setting>
      <Setting id="wrapCode">
        {(name) => (
          <Switch
            label={name}
            checked={preference(preferences, "wrapCode")}
            onChange={(on) =>
              apply({ ...values, view: withPreference(preferences, "wrapCode", on) })
            }
          />
        )}
      </Setting>
      {kept && <KeptConversationsRow kept={kept} />}
    </SettingsCard>
  );
}

/** What Matter's phone app keeps of the conversations it drew, and Clear,
 * which empties it, there while anything is kept. Clear covers what the page
 * holds of a computer that isn't connected too: its conversations are let go
 * (`forgetConversationsOf`), and nothing of it is shown until it answers
 * again (`PhoneKept.unshown`), so an open window of it shows where that
 * computer stands, as after a cold start; a connected computer's stays,
 * live, and the page's connections are as they were. What a Clear came to
 * is the store's (`refused`), so this row drawn anew still says it. */
export function KeptConversationsRow({ kept }: { kept: PhoneKept }) {
  const any = useSyncExternalStore(kept.subscribe, kept.any);
  const refused = useSyncExternalStore(kept.subscribe, kept.refused);
  const held = useAtomValue(connectionsAtom);
  const clear = () => {
    const away = held.all
      .filter((each) => each.state.kind === "away")
      .map((each) => each.computer.id);
    // Its refusal is logged by the store and said beside the row (`refused`).
    kept.clear(away).catch(() => {});
    for (const computer of away) forgetConversationsOf(computer);
  };
  return (
    <SettingRow
      name="Conversations kept on this phone"
      description="The last messages of conversations you opened here, for seven days."
      {...(refused ? { note: <ProblemNotice problem={NOT_CLEARED} /> } : {})}
    >
      <Button size="sm" variant="ghost" disabled={!any} onClick={clear}>
        Clear
      </Button>
    </SettingRow>
  );
}

/** What a Clear the phone's database refused says: nothing more is shown of
 * what it kept, and the phone deletes it as the app next opens. */
const NOT_CLEARED: Problem = {
  code: "PHONE_KEPT_NOT_CLEARED",
  message: "This phone couldn't clear them.",
  guidance: "Try again.",
};
