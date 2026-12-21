import {
  Button,
  Icon,
  MenuField,
  ProblemNotice,
  SettingRow,
  SettingsCard,
  Switch,
  TextAreaField,
  TextField,
} from "@matter/ui";
import * as Schema from "effect/Schema";
import { type ChangeEvent, createContext, useEffect, useEffectEvent, useState } from "react";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import type { DesktopBridge } from "../../sdk/desktop.ts";
import { Setting } from "../../sdk/settings.ts";
import type { Runtime } from "../quark-runtime.tsx";
import type { RunPort } from "../window-port.ts";

type Row = NonNullable<QuarkDescriptor["manifest"]["settingRows"]>[number];
type Live = { value: unknown } | { problem: string };
export interface ResetEntry {
  id: string;
  name: string;
  owner: string;
  shortcuts?: true;
  reset(): Promise<void>;
}
export const ExtraDefaults = createContext<readonly ResetEntry[]>([]);

/** Each port's own number, so the rows follow a new one: a restart or a Reload. */
const portNumbers = new WeakMap<RunPort, number>();
let portsSeen = 0;
const numberOf = (port: RunPort) => {
  const known = portNumbers.get(port);
  if (known !== undefined) return known;
  portsSeen += 1;
  portNumbers.set(port, portsSeen);
  return portsSeen;
};

/** Values belong to the running settings service, read and written through
 * its run's one port, the one its windows use (`QuarkLoader`): a restart or
 * a Reload binds the page anew with them, and a state lost there is the
 * binding lost, which offers Reload. No shell store writes them. */
export function useQuarkSettings(
  quarks: readonly QuarkDescriptor[],
  runtimes: Readonly<Record<string, Runtime>>,
) {
  const [live, setLive] = useState<Record<string, Live>>({});
  // Its process serves its rows: a quark with no backend has none, and one
  // whose run isn't bound yet waits for it.
  const ports: Record<string, RunPort> = {};
  for (const quark of quarks) {
    const runtime = runtimes[quark.installation];
    if (quark.status !== "ready" || quark.run === "none" || !quark.enabled) continue;
    if (!quark.manifest.settingRows?.length || runtime?.phase !== "ready") continue;
    if (runtime.run === quark.run && runtime.ui.port) ports[quark.installation] = runtime.ui.port;
  }
  const bound = Object.entries(ports)
    .map(([installation, port]) => `${installation}:${numberOf(port)}`)
    .join("\n");
  const readBound = useEffectEvent(() => ({ quarks, ports }));
  useEffect(() => {
    let current = true;
    setLive({});
    const { quarks, ports } = readBound();
    const stops: (() => void)[] = [];
    for (const quark of quarks) {
      const port = ports[quark.installation];
      if (!port) continue;
      for (const row of quark.manifest.settingRows ?? []) {
        if (row.kind === "secret") continue;
        const id = `${quark.installation}:${row.key}`;
        stops.push(
          port.live("settings", row.key, {
            value: (value) => {
              if (current) setLive((before) => ({ ...before, [id]: { value } }));
            },
            lost: (problem) => {
              if (current) setLive((before) => ({ ...before, [id]: { problem: problem.message } }));
            },
          }),
        );
      }
    }
    return () => {
      current = false;
      for (const stop of stops) stop();
    };
  }, [bound]);
  const call = async (
    quark: QuarkDescriptor,
    row: Row,
    method: "set" | "reset",
    value?: unknown,
  ) => {
    const port = ports[quark.installation];
    if (!port || quark.status !== "ready") return;
    const reply = await port.call(
      "settings",
      method,
      { key: row.key, ...(method === "set" ? { value } : {}) },
      new AbortController().signal,
    );
    if (!reply.ok) throw new Error(reply.error.message);
  };
  const changed: ResetEntry[] = quarks.flatMap((quark) =>
    quark.status !== "ready"
      ? []
      : (quark.manifest.settingRows ?? []).flatMap((row) => {
          const id = `${quark.installation}:${row.key}`;
          const state = live[id];
          return row.kind !== "secret" && state && "value" in state && state.value !== row.default
            ? [
                {
                  id,
                  name: row.title,
                  owner: quark.manifest.title,
                  reset: () => call(quark, row, "reset"),
                },
              ]
            : [];
        }),
  );
  return { live, changed, call };
}

/** The row's own schema, as its quark's `Setting` made it from the same row:
 * what the backend's `set` takes, the page takes. */
function takes(row: Row, value: unknown) {
  const { title, help } = row;
  const schema =
    row.kind === "number"
      ? Setting.number({
          title,
          help,
          min: row.min ?? Number.NEGATIVE_INFINITY,
          max: row.max ?? Number.POSITIVE_INFINITY,
          default: row.default as number,
        }).schema
      : Setting.text({
          title,
          help,
          ...(row.maxLength === undefined ? {} : { maxLength: row.maxLength }),
          default: row.default as string,
        }).schema;
  return Schema.is(schema)(value);
}

/** Why the row doesn't take what was typed. */
const refusal = (row: Row) =>
  row.kind === "number"
    ? `${row.title} takes a number from ${row.min} to ${row.max}.`
    : row.maxLength === undefined
      ? `${row.title} is too long.`
      : `${row.title} takes at most ${row.maxLength} ${row.maxLength === 1 ? "character" : "characters"}.`;

/**
 * A text or number row: what the person types is theirs until they leave the
 * field, which saves it if the row takes it. A value that arrives meanwhile
 * (another window, the quark itself) shows once they leave without a change,
 * so it never takes their draft or their place in it.
 */
function DraftField({
  row,
  value,
  disabled,
  invalid,
  onCommit,
  onRefused,
}: {
  row: Row;
  value: unknown;
  disabled: boolean;
  /** Its row says why what was typed or saved failed. */
  invalid: boolean;
  /** Saves it, answering whether it saved. */
  onCommit(value: string | number): Promise<boolean>;
  /** Says why what they typed can't be saved. */
  onRefused(why: string): void;
}) {
  const [draft, setDraft] = useState<string>();
  const saved = String(value);
  const field = {
    "aria-label": row.title,
    value: draft ?? saved,
    disabled,
    invalid,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setDraft(event.target.value),
    onBlur: () => {
      if (draft === undefined) return;
      if (draft === saved) return setDraft(undefined);
      const typed = draft;
      const next = row.kind === "number" ? (typed.trim() ? Number(typed) : Number.NaN) : typed;
      // One the row doesn't take, or that doesn't save, stays as typed to put right.
      if (!takes(row, next)) return onRefused(refusal(row));
      void onCommit(next).then((ok) => {
        if (ok) setDraft((now) => (now === typed ? undefined : now));
      });
    },
  };
  if (row.kind === "text" && row.multiline)
    return <TextAreaField {...field} rows={1} noResize className="quark-setting-multiline" />;
  return (
    <TextField
      {...field}
      type={row.kind === "number" ? "number" : "text"}
      min={row.min}
      max={row.max}
      // Any number in range is the row's: the browser's own step is 1.
      step={row.step ?? "any"}
    />
  );
}

/** One row: its control, and its own wait and failure, which no other row's
 * change clears. A failure, however long, is the row's note, under its name
 * and control at the row's width: in the control it would widen that
 * column and squeeze the name to a letter a line. */
function QuarkRow({
  quark,
  row,
  settings,
  bridge,
  found,
}: {
  quark: QuarkDescriptor;
  row: Row;
  settings: ReturnType<typeof useQuarkSettings>;
  bridge: DesktopBridge | undefined;
  found: number | undefined;
}) {
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  /** Runs `work`, answering whether it succeeded; a failure shows in the row. */
  const act = (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setProblem("");
    return work()
      .then(
        () => true,
        (error: Error) => {
          setProblem(error.message);
          return false;
        },
      )
      .finally(() => setBusy(false));
  };
  const state = settings.live[`${quark.installation}:${row.key}`];
  const saved = quark.savedSecretRows?.includes(row.key);
  const secretDetail =
    row.kind === "secret"
      ? quark.setup?.find((need) => need.setting === row.key)?.detail
      : undefined;
  const ready = quark.status === "ready" && quark.enabled;
  const value = state && "value" in state ? state.value : undefined;
  const set = (value: unknown) => act(() => settings.call(quark, row, "set", value));
  const unread = state && "problem" in state ? state.problem : undefined;
  return (
    <SettingRow
      name={row.title}
      description={row.help}
      found={found}
      stacked={row.multiline}
      note={
        unread !== undefined ? (
          <span role="alert">{unread}</span>
        ) : problem ? (
          <ProblemNotice problem={{ message: problem }} />
        ) : (
          secretDetail && <span role="alert">{secretDetail}</span>
        )
      }
    >
      {!ready ? (
        <span>{quark.manifest.title} isn't running.</span>
      ) : row.kind === "secret" ? (
        <>
          {saved && (
            <span className="quark-secret-saved">
              <Icon name="check" />
              Saved
            </span>
          )}
          <Button
            size="sm"
            busy={busy}
            aria-label={`${saved ? "Replace" : "Set"} ${row.title}`}
            onClick={() =>
              act(async () => {
                if (!bridge) return;
                const result = await bridge.requestSettingSecret(
                  {
                    id: quark.manifest.id,
                    installation: quark.installation,
                    revision: quark.revision,
                  },
                  row.secret ?? row.key,
                );
                if (!result.ok) throw new Error(result.message);
              })
            }
          >
            {saved ? "Replace…" : "Set…"}
          </Button>
        </>
      ) : unread !== undefined ? null : value === undefined ? (
        <span role="status">Loading…</span>
      ) : row.kind === "toggle" ? (
        <Switch label={row.title} checked={value === true} disabled={busy} onChange={set} />
      ) : row.kind === "select" ? (
        <MenuField
          label={row.title}
          value={String(value)}
          options={row.options ?? []}
          disabled={busy}
          onChange={set}
        />
      ) : (
        <DraftField
          row={row}
          value={value}
          disabled={busy}
          invalid={problem !== ""}
          onCommit={set}
          onRefused={setProblem}
        />
      )}
    </SettingRow>
  );
}

export function QuarkSettings({
  quark,
  settings,
  bridge,
  found,
}: {
  quark: QuarkDescriptor;
  settings: ReturnType<typeof useQuarkSettings>;
  bridge?: DesktopBridge;
  found?: { key: string; at: number };
}) {
  const rows = quark.manifest.settingRows ?? [];
  const draw = (row: Row) => (
    <QuarkRow
      key={row.key}
      quark={quark}
      row={row}
      settings={settings}
      bridge={bridge}
      found={found?.key === row.key ? found.at : undefined}
    />
  );
  return <SettingsCard>{rows.map(draw)}</SettingsCard>;
}
