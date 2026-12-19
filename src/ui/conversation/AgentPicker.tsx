// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ModelPickerContent.tsx

import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  type AgentChoice,
  type AgentState,
  DEFAULT_CHOICE,
  MODEL_OPTION,
} from "../../sdk/agent-state.ts";
import {
  AGENT_ENGINES,
  type AgentEngine,
  type AgentEngineChoice,
  agentEngineName,
} from "../../sdk/agents.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import type { Favourite } from "../../sdk/preferences.ts";
import { AgentIcon } from "../AgentIcon.tsx";
import { byFinger, useHand } from "../hand.ts";
import { Icon } from "../icons.tsx";
import { usePopoverMenu } from "../menu.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { useEngineOptions } from "./engine-options.ts";
import { ConversationHostContext } from "./host.ts";
import { Chevron, Working } from "./marks.tsx";
import { UNTIL_STARTED } from "./options-codes.ts";
import { Choice, Feedback, isToggle, useChoice } from "./Switches.tsx";
import type { ConversationOption } from "./types.ts";
import { useFinger } from "./use-finger.ts";

/** A shield, for Permissions. */
const SHIELD = <Icon name="access" className="conversation-switch-icon" />;

/** A star, outlined, or filled once starred (by CSS, from `aria-pressed`). */
const STAR = <Icon name="star" />;

/** The picker's foot while it is open: its parts that outlive it draw their controls there. */
export interface AgentPickerHandle {
  open(): void;
}
const Foot = createContext<HTMLElement | null>(null);
function InFoot({ children }: { children: ReactNode }) {
  const into = useContext(Foot);
  return into ? createPortal(children, into) : null;
}

/** An agent the rail offers, as far as the picker knows it. */
type Offered = Pick<AgentEngineChoice, "id" | "name" | "effort">;

/** What an option runs with for `value`: that value where its list holds it,
 * else the engine's own (`default`), as with nothing chosen; none where the
 * engine doesn't say. */
const runs = (option: ConversationOption, value: string | undefined) =>
  value === undefined || value === DEFAULT_CHOICE
    ? option.default
    : option.values.some((entry) => entry.value === value)
      ? value
      : undefined;

/** A value's name in an option's list. */
const nameIn = (values: ConversationOption["values"], value: string) =>
  values.find((entry) => entry.value === value)?.name ?? value;

const fits = (query: string, ...words: string[]) =>
  words.join(" ").toLowerCase().includes(query.trim().toLowerCase());

/**
 * What the agent runs on, as one chip in the message box's row: its icon, the
 * model and the effort that run. Pressed, it opens the picker: the starred
 * models and the agents in a rail, the chosen agent's models with a search
 * over them, the model's efforts beside them, and at the foot Permissions
 * (Plan last among them), the engine's other choices and Restart. Each list
 * holds only what can run: with nothing chosen, the engine's own is checked,
 * and tagged Default. An agent pressed in the rail only shows its models:
 * the conversation moves when one of them is picked. Each choice says how
 * its change goes on the box's line, open or shut.
 */
export function AgentPicker({
  ref,
  engines,
  engine,
  options,
  needed,
  optionsProblem,
  optionsUntilUsed = false,
  connection,
  onEngine,
  onOption,
  onRestart,
  permissions,
}: {
  ref?: Ref<AgentPickerHandle>;
  engines?: readonly AgentEngineChoice[] | undefined;
  engine: { value: AgentEngine | undefined; choice?: AgentChoice | undefined };
  options: readonly ConversationOption[];
  /** The choice that needs a pick: an option's ID, or `mode` for Permissions. */
  needed?: string | undefined;
  /** Why its engine's choices couldn't be read before it ever connected,
   * said where its models would be. */
  optionsProblem?: string | undefined;
  /** Its engine's choices are read once a conversation on it starts
   * (`optionsProblem` says so): choosing it reads them. */
  optionsUntilUsed?: boolean;
  /** How its conversation's engine is connected; none before the
   * conversation exists (`NewConversation`). */
  connection?: AgentState["connection"];
  /** Moves the conversation to another engine, on `model` where given (a
   * starred one); none where it stays on its own. `false` where a later
   * pick replaced it: the picker lets go of it. */
  onEngine?(engine: AgentEngine, model?: string): Promise<unknown>;
  onOption(id: string, value: string): Promise<void>;
  onRestart?(): void;
  /** How much it may do unasked, which only the person changes: the
   * engine's ways, then Plan where it has one. */
  permissions?: {
    value: string;
    values: readonly { value: string; name: string; description?: string }[];
    choice?: AgentChoice | undefined;
    onPick(value: string): Promise<void>;
  };
}) {
  const host = useContext(ConversationHostContext);
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  // Placed once its foot is there for Permissions and the rest to draw into.
  const { open, setOpen, wrap, trigger, close } = usePopoverMenu(false, foot !== null);
  useImperativeHandle(ref, () => ({ open: () => setOpen(true) }), [setOpen]);
  const [query, setQuery] = useState("");
  /** The rail's star is pressed: the starred models show in place of an agent's. */
  const [starred, setStarred] = useState(false);
  /** Another agent pressed in the rail, whose models show. Looking moves nothing. */
  const [looking, setLooking] = useState<AgentEngine>();
  /** The panel's height as it opened, which it keeps while the rail shows
   * another list, so the rail under the pointer doesn't move. */
  const [held, setHeld] = useState<number>();
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  /** The model a move to another agent takes, for the move's one run. */
  const carried = useRef<string | undefined>(undefined);
  const offered: readonly Offered[] =
    engines ?? AGENT_ENGINES.map((id) => ({ id, name: agentEngineName(id) }));
  const named = (id: AgentEngine): Offered =>
    offered.find((each) => each.id === id) ?? { id, name: agentEngineName(id) };
  const current = engine.value ? named(engine.value) : undefined;
  const model = options.find((option) => option.id === MODEL_OPTION && !isToggle(option));
  const effort = options.find(
    (option) => option.id === current?.effort && option.id !== MODEL_OPTION && !isToggle(option),
  );
  const rest = options.filter((option) => option !== model && option !== effort);
  const engineChoice = useChoice(engine.value ?? "", engine.choice, async (value) => {
    const picked = offered.find((each) => each.id === value)?.id;
    const model = carried.current;
    carried.current = undefined;
    if (!picked || !onEngine) throw new Error(`Unknown engine: ${value}`);
    if (model) host?.agentChoices?.remember(picked, MODEL_OPTION, model);
    return await onEngine(picked, model);
  });
  const modelChoice = useChoice(model?.value ?? "", model?.choice, async (value) => {
    if (!engine.value) return;
    host?.agentChoices?.remember(engine.value, MODEL_OPTION, value);
    await onOption(MODEL_OPTION, value);
  });
  const effortChoice = useChoice(effort?.value ?? "", effort?.choice, async (value) => {
    if (!engine.value || !effort) return;
    host?.agentChoices?.remember(engine.value, effort.id, value);
    await onOption(effort.id, value);
  });
  // A move to another engine reads as that engine until it is on it.
  const shownEngine = engineChoice.choice?.value ?? engine.value;
  const moving = shownEngine !== engine.value ? named(shownEngine as AgentEngine) : undefined;
  const modelRuns = model && runs(model, modelChoice.choice?.value ?? model.value);
  const effortRuns = effort && runs(effort, effortChoice.choice?.value ?? effort.value);
  const modelName = model && modelRuns !== undefined ? nameIn(model.values, modelRuns) : "";
  const effortName = effort && effortRuns !== undefined ? nameIn(effort.values, effortRuns) : "";
  const shown = moving ?? current;
  // A refused move stays on the chip; in the picker the agent it is on shows again.
  const underWay = moving && engineChoice.choice?.state !== "failed" ? moving : undefined;
  const other = !starred && !underWay && looking && looking !== engine.value ? looking : undefined;
  const needsSetup =
    connection === "needsSetup" ||
    connection === "needsSignIn" ||
    (host ? host.engineSetup(engine.value, connection ?? "stopped") !== null : false);
  const paneRead = useEngineOptions(
    other ??
      (open && needsSetup && optionsProblem && options.length === 0 ? engine.value : undefined),
  );
  const otherModel =
    paneRead?.state === "ready"
      ? paneRead.options.options.find((option) => option.id === MODEL_OPTION)
      : undefined;
  const viewed = other ? named(other) : (underWay ?? current);
  const reads = moving
    ? moving.name
    : [current?.name, modelName, effortName].filter(Boolean).join(" · ") || "Choose an agent";
  const failed = connection === "failed" || connection === "stopped";
  const problemPane = (problem: Problem, setup = true) => (
    <div className="conversation-picker-other">
      <p role="note">{problemLine(problem)}</p>
      {setup && host && problem.code !== "ENGINE_OPTIONS_FAILED" && (
        <button
          type="button"
          className="matter-menu-item"
          onClick={() => {
            close();
            host.openAgents(viewed?.id);
          }}
        >
          <span className="matter-menu-check" aria-hidden="true" />
          <span className="matter-menu-name">Set up {viewed?.name}</span>
        </button>
      )}
    </div>
  );
  const busy = (choice: ReturnType<typeof useChoice>, remote?: AgentChoice) =>
    choice.sending || remote?.state === "applying";
  const favourites = host?.favourites;
  const currentEngine = engine.value;
  const isStarred = (engine: AgentEngine, value: string) =>
    favourites?.list.some((each) => each.engine === engine && each.model === value) === true;
  // Opening, the search takes the keys; with no models, the chosen agent
  // does. Under a finger nothing moves: a focused search raises the keyboard
  // before anyone types, and a focused agent shows its ring and its name.
  const finger = useFinger();
  // biome-ignore lint/correctness/useExhaustiveDependencies: only as it opens; a finger coming or going later moves no focus
  useEffect(() => {
    if (!open) {
      setQuery("");
      setStarred(false);
      setLooking(undefined);
      setHeld(undefined);
      return;
    }
    if (finger) return;
    (search.current ?? wrap.current?.querySelector<HTMLElement>('[aria-checked="true"]'))?.focus();
  }, [open, wrap]);
  // As it opens, once placed, the model that runs is in view.
  useEffect(() => {
    if (open && foot)
      wrap.current
        ?.querySelector('[aria-label="Model"] [aria-checked="true"]')
        ?.scrollIntoView?.({ block: "nearest" });
  }, [open, foot, wrap]);
  // A pick stores its value, the engine's own too: only the stored one again is no change.
  const pickModel = (value: string) => {
    close();
    const stored = modelChoice.choice?.value ?? model?.value;
    if (value !== stored || modelChoice.choice?.state === "failed") void modelChoice.pick(value);
  };
  /** A move to the agent looked at, on the model the person pressed. */
  const moveTo = (to: AgentEngine, value?: string) => {
    close();
    carried.current = value;
    void engineChoice.pick(to);
  };
  /** A starred model: on its own agent a pick, else a move that takes it. */
  const pickFavourite = (favourite: Favourite) => {
    if (favourite.engine === engine.value && !moving) return pickModel(favourite.model);
    close();
    carried.current = favourite.model;
    void engineChoice.pick(favourite.engine);
  };
  const listed = other ? otherModel : model;
  const models = listed
    ? listed.values.filter((entry) => fits(query, entry.name, entry.value))
    : [];
  const stars = (favourites?.list ?? []).filter(
    (each) => offered.some((agent) => agent.id === each.engine) && fits(query, each.name),
  );
  const searching = query.trim().length > 0;
  // An agent's models read for the first time keep the search's place for them.
  const firstRead = other !== undefined && paneRead?.state === "loading";
  const searches = starred ? (favourites?.list.length ?? 0) > 0 : listed !== undefined || firstRead;
  const hold = () => setHeld((height) => height ?? panel.current?.offsetHeight);
  // The foot is the agent it is on: looking at another, it shows nothing of this one's.
  const into = open && !other ? foot : null;
  return (
    <>
      <span ref={wrap} className="matter-conversation conversation-choice conversation-picker">
        <button
          ref={trigger}
          type="button"
          className="conversation-switch conversation-picker-toggle"
          aria-label="Agent and model"
          aria-haspopup="dialog"
          aria-expanded={open}
          title={reads}
          data-needed={needed ? "" : undefined}
          aria-busy={connection === "connecting" || undefined}
          onClick={() => setOpen(!open)}
        >
          {shown && <AgentIcon engine={shown.id} />}
          {moving ? (
            <span className="conversation-switch-value">{moving.name}</span>
          ) : (
            <>
              <span className="conversation-switch-value conversation-picker-model">
                {modelName || current?.name || "Agent"}
              </span>
              {effortName && (
                <span className="conversation-switch-value conversation-picker-effort">
                  {" · "}
                  {effortName}
                </span>
              )}
            </>
          )}
          <Chevron direction="down" />
        </button>
        {open && (
          <div
            ref={panel}
            className="matter-menu conversation-menu conversation-picker-menu"
            role="dialog"
            aria-label="Agent and model"
            data-searching={searching ? "" : undefined}
            style={held === undefined ? undefined : { height: held }}
            onKeyDown={moveInGroup}
          >
            {(onEngine || favourites) && (
              <div className="conversation-picker-rail" role="radiogroup" aria-label="Agent">
                {favourites && (
                  <Tooltip label="Favourites">
                    {/* biome-ignore lint/a11y/useSemanticElements: an icon button in a rail, which a radio input doesn't draw. */}
                    <button
                      type="button"
                      role="radio"
                      aria-checked={starred}
                      className="conversation-picker-agent conversation-picker-stars"
                      onClick={() => {
                        hold();
                        setStarred(true);
                      }}
                    >
                      {STAR}
                    </button>
                  </Tooltip>
                )}
                {onEngine &&
                  offered.map((each) => (
                    <Tooltip key={each.id} label={each.name}>
                      {/* biome-ignore lint/a11y/useSemanticElements: an icon button in a rail, which a radio input doesn't draw. */}
                      <button
                        type="button"
                        role="radio"
                        aria-checked={!starred && each.id === (other ?? viewed?.id)}
                        className="conversation-picker-agent"
                        onClick={() => {
                          hold();
                          setStarred(false);
                          setQuery("");
                          setLooking(each.id);
                        }}
                      >
                        <AgentIcon engine={each.id} size="md" />
                      </button>
                    </Tooltip>
                  ))}
              </div>
            )}
            <div className="conversation-picker-main">
              <div className="conversation-picker-pane">
                <div className="conversation-picker-head">
                  {starred ? (
                    <span>Favourites</span>
                  ) : (
                    <>
                      {viewed && <AgentIcon engine={viewed.id} />}
                      <span>{viewed?.name ?? "Choose an agent"}</span>
                    </>
                  )}
                </div>
                {searches && (
                  <input
                    ref={search}
                    type="search"
                    className="conversation-picker-search"
                    aria-label="Search models"
                    placeholder="Search models"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowDown") {
                        event.preventDefault();
                        wrap.current
                          ?.querySelector<HTMLElement>(
                            `[aria-label="${starred ? "Favourites" : "Model"}"] [role="radio"]`,
                          )
                          ?.focus();
                      } else if (event.key === "Enter") {
                        event.preventDefault();
                        const first = starred ? stars[0] : models[0];
                        if (!first) return;
                        if ("engine" in first) pickFavourite(first);
                        else if (other) moveTo(other, first.value);
                        else pickModel(first.value);
                      }
                    }}
                  />
                )}
                {starred ? (
                  <div className="conversation-picker-columns">
                    <div
                      className="conversation-picker-values"
                      role="radiogroup"
                      aria-label="Favourites"
                    >
                      {(favourites?.list.length ?? 0) === 0 && (
                        <p className="conversation-menu-note">No favourites yet</p>
                      )}
                      {stars.map((each) => (
                        <Row
                          key={`${each.engine} ${each.model}`}
                          name={each.name}
                          checked={
                            !moving && each.engine === engine.value && each.model === modelRuns
                          }
                          busy={
                            busy(engineChoice, engine.choice) || busy(modelChoice, model?.choice)
                          }
                          icon={<AgentIcon engine={each.engine} />}
                          star={{ on: true, toggle: () => favourites?.toggle(each) }}
                          onPick={() => pickFavourite(each)}
                        />
                      ))}
                    </div>
                  </div>
                ) : underWay ? (
                  <p className="conversation-menu-note" role="status">
                    Moving to {underWay.name}
                  </p>
                ) : other ? (
                  firstRead ? (
                    <p className="conversation-picker-loading">
                      <Working label={`Loading ${viewed?.name}'s models`} />
                      <span aria-hidden="true">Loading {viewed?.name}'s models…</span>
                    </p>
                  ) : otherModel ? (
                    <>
                      {/* Read before and failed now: the list stays, with why. */}
                      {paneRead?.state === "ready" &&
                        paneRead.problem &&
                        problemPane(paneRead.problem)}
                      <div className="conversation-picker-columns">
                        <Values
                          label="Model"
                          option={otherModel}
                          values={models}
                          shown={undefined}
                          needed={false}
                          busy={busy(engineChoice, engine.choice)}
                          {...(favourites
                            ? {
                                stars: {
                                  on: (value: string) => isStarred(other, value),
                                  toggle: (entry: { value: string; name: string }) =>
                                    favourites.toggle({
                                      engine: other,
                                      model: entry.value,
                                      name: entry.name,
                                    }),
                                },
                              }
                            : {})}
                          onPick={(value) => moveTo(other, value)}
                          empty={query ? "No model fits that" : undefined}
                        />
                      </div>
                    </>
                  ) : paneRead?.state === "failed" && paneRead.problem.code === UNTIL_STARTED ? (
                    // Its choices are read once a conversation on it starts: choosing it does.
                    <div className="conversation-picker-other">
                      <p role="note">{paneRead.problem.message}</p>
                      <button
                        type="button"
                        className="matter-menu-item"
                        aria-disabled={busy(engineChoice, engine.choice) || undefined}
                        onClick={() => {
                          if (!busy(engineChoice, engine.choice)) moveTo(other);
                        }}
                      >
                        <span className="matter-menu-check" aria-hidden="true" />
                        <span className="matter-menu-name">Use {viewed?.name}</span>
                      </button>
                    </div>
                  ) : paneRead?.state === "failed" ? (
                    problemPane(paneRead.problem)
                  ) : paneRead?.state === "ready" ? (
                    // An agent with no models to list is taken by its one row.
                    <div className="conversation-picker-other">
                      <button
                        type="button"
                        className="matter-menu-item"
                        aria-disabled={busy(engineChoice, engine.choice) || undefined}
                        onClick={() => {
                          if (!busy(engineChoice, engine.choice)) moveTo(other);
                        }}
                      >
                        <span className="matter-menu-check" aria-hidden="true" />
                        <span className="matter-menu-name">Use {viewed?.name}</span>
                      </button>
                    </div>
                  ) : null
                ) : (
                  <>
                    {optionsProblem &&
                    options.length === 0 &&
                    optionsUntilUsed &&
                    onEngine &&
                    engine.value ? (
                      // Its choices are read once a conversation on it starts: choosing it does.
                      <div className="conversation-picker-other">
                        <p role="note">{optionsProblem}</p>
                        <button
                          type="button"
                          className="matter-menu-item"
                          onClick={() => {
                            close();
                            if (engine.value) void onEngine(engine.value);
                          }}
                        >
                          <span className="matter-menu-check" aria-hidden="true" />
                          <span className="matter-menu-name">
                            Use {current?.name ?? engine.value}
                          </span>
                        </button>
                      </div>
                    ) : (
                      optionsProblem &&
                      options.length === 0 &&
                      problemPane(
                        paneRead?.state === "failed"
                          ? paneRead.problem
                          : { message: optionsProblem },
                        needsSetup,
                      )
                    )}
                    <div className="conversation-picker-columns">
                      {model && (
                        <Values
                          label="Model"
                          option={model}
                          values={models}
                          shown={modelRuns}
                          needed={needed === model.id}
                          busy={busy(modelChoice, model.choice)}
                          {...(favourites && currentEngine
                            ? {
                                stars: {
                                  on: (value: string) => isStarred(currentEngine, value),
                                  toggle: (entry: { value: string; name: string }) =>
                                    favourites.toggle({
                                      engine: currentEngine,
                                      model: entry.value,
                                      name: entry.name,
                                    }),
                                },
                              }
                            : {})}
                          onPick={pickModel}
                          empty={query ? "No model fits that" : undefined}
                        />
                      )}
                      {effort && (
                        <Values
                          label={effort.name}
                          option={effort}
                          values={effort.values}
                          shown={effortRuns}
                          needed={needed === effort.id}
                          busy={busy(effortChoice, effort.choice)}
                          effort
                          onPick={(value) => {
                            close();
                            const stored = effortChoice.choice?.value ?? effort.value;
                            if (value !== stored || effortChoice.choice?.state === "failed")
                              void effortChoice.pick(value);
                          }}
                        />
                      )}
                    </div>
                  </>
                )}
              </div>
              <div className="conversation-picker-foot" hidden={other !== undefined}>
                {/* Permissions and the engine's other choices, which outlive the picker. */}
                <div ref={setFoot} className="conversation-picker-slot" />
                {onRestart && !other && (
                  <button
                    type="button"
                    className="conversation-switch conversation-reconnect"
                    title={`Restart ${current?.name}. It keeps this conversation when it can.`}
                    data-problem={failed ? "" : undefined}
                    onClick={() => {
                      close();
                      onRestart();
                    }}
                  >
                    <Icon name="restart" className="conversation-switch-icon" />
                    <span className="conversation-switch-value">Restart {current?.name}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </span>
      <Feedback label="Agent" value={shown?.name ?? "Agent"} choice={engineChoice.choice} />
      {model && (
        <Feedback label={model.name} value={modelName || model.name} choice={modelChoice.choice} />
      )}
      {effort && (
        <Feedback
          label={effort.name}
          value={effortName || effort.name}
          choice={effortChoice.choice}
        />
      )}
      <Foot.Provider value={into}>
        {permissions && (
          <Choice
            label="Permissions"
            icon={SHIELD}
            value={permissions.value}
            values={permissions.values}
            {...(permissions.choice ? { choice: permissions.choice } : {})}
            needed={needed === "mode"}
            disabled={false}
            into={into}
            onPick={permissions.onPick}
          />
        )}
        {rest.map((option) =>
          isToggle(option) ? (
            <FootSwitch
              key={option.id}
              option={option}
              onPick={(value) => onOption(option.id, value)}
            />
          ) : (
            <Choice
              key={option.id}
              label={option.name}
              value={runs(option, option.value) ?? option.value}
              values={option.values}
              {...(option.choice ? { choice: option.choice } : {})}
              needed={needed === option.id}
              disabled={false}
              into={into}
              onPick={(value) => onOption(option.id, value)}
            />
          ),
        )}
      </Foot.Provider>
    </>
  );
}

/** The arrows move through the radio group they are pressed in. */
function moveInGroup(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const group = (event.target as HTMLElement).closest('[role="radiogroup"]');
  if (!group) return;
  const items = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
  const at = items.indexOf(event.target as HTMLElement);
  if (at < 0) return;
  event.preventDefault();
  const step = event.key === "ArrowDown" ? 1 : -1;
  items[(at + step + items.length) % items.length]?.focus();
}

/** One column of the picker: a choice's values, the one that runs checked
 * and the engine's own tagged Default; a model's starred where it can be. */
function Values({
  label,
  option,
  values,
  shown,
  needed,
  busy,
  effort,
  stars,
  empty,
  onPick,
}: {
  label: string;
  option: ConversationOption;
  /** The values shown: the option's, or those the search left. */
  values: ConversationOption["values"];
  /** The value that runs (`runs`). */
  shown: string | undefined;
  needed: boolean;
  busy: boolean;
  effort?: boolean;
  stars?: {
    on(value: string): boolean;
    toggle(entry: { value: string; name: string }): void;
  };
  /** What it says when nothing fits the search. */
  empty?: string | undefined;
  onPick(value: string): void;
}) {
  return (
    <div
      className="conversation-picker-values"
      role="radiogroup"
      aria-label={label}
      data-needed={needed ? "" : undefined}
      data-effort={effort ? "" : undefined}
    >
      <span className="conversation-menu-heading" aria-hidden="true">
        {label}
      </span>
      {values.length === 0 && empty && <p className="conversation-menu-note">{empty}</p>}
      {values.map((entry) => (
        <Row
          key={entry.value}
          name={entry.name}
          checked={entry.value === shown}
          busy={busy}
          {...(entry.description ? { description: entry.description } : {})}
          {...(entry.value === option.default ? { tag: "Default" } : {})}
          {...(stars
            ? { star: { on: stars.on(entry.value), toggle: () => stars.toggle(entry) } }
            : {})}
          onPick={() => onPick(entry.value)}
        />
      ))}
    </div>
  );
}

/** One pick in a column: its check, its icon where it names another agent's
 * model, its name and tag, and its star, shown on hover and focus, filled
 * once starred. */
function Row({
  name,
  description,
  checked,
  busy,
  icon,
  tag,
  star,
  onPick,
}: {
  name: string;
  description?: string;
  checked: boolean;
  busy: boolean;
  icon?: ReactNode;
  tag?: string;
  star?: { on: boolean; toggle(): void };
  onPick(): void;
}) {
  const hand = useHand();
  return (
    <div className="conversation-picker-row">
      {/* biome-ignore lint/a11y/useSemanticElements: a row with its check and its tag, which a radio input doesn't lay out. */}
      <button
        type="button"
        role="radio"
        aria-checked={checked}
        aria-disabled={busy || undefined}
        className="matter-menu-item"
        title={description}
        onClick={(event) => {
          if (busy) return;
          if (byFinger(event)) hand.touched("tap");
          onPick();
        }}
      >
        <span className="matter-menu-check" aria-hidden="true">
          {checked && <Icon name="check" />}
        </span>
        <span className="matter-menu-name">
          {icon}
          {name}
        </span>
        {tag && <span className="conversation-picker-default">{tag}</span>}
      </button>
      {star && (
        <Tooltip label={star.on ? "Unstar" : "Star"}>
          <button
            type="button"
            className="conversation-picker-star"
            aria-label={star.on ? `Unstar ${name}` : `Star ${name}`}
            aria-pressed={star.on}
            onClick={star.toggle}
          >
            {STAR}
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** An option that is only on or off, at the picker's foot: what being on
 * means, such as what it costs, under its name, to weigh before pressing it. */
function FootSwitch({
  option,
  onPick,
}: {
  option: ConversationOption;
  onPick(value: string): Promise<void>;
}) {
  const local = useChoice(option.value, option.choice, onPick);
  const on = (local.choice?.value ?? option.value) === "on";
  const meaning = option.values.find((entry) => entry.value === "on")?.description;
  const busy = local.sending || option.choice?.state === "applying";
  return (
    <>
      <InFoot>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-disabled={busy || undefined}
          className="conversation-switch conversation-foot-switch"
          data-meaning={meaning ? "" : undefined}
          onClick={() => {
            if (!busy) void local.pick(on ? "off" : "on");
          }}
        >
          <span className="conversation-switch-value">{option.name}</span>
          {meaning && <span className="conversation-foot-switch-line">{meaning}</span>}
        </button>
      </InFoot>
      <Feedback
        label={option.name}
        value={`${option.name} ${on ? "on" : "off"}`}
        choice={local.choice}
      />
    </>
  );
}
