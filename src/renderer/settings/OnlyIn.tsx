import { AgentIcon, Button, Icon } from "@matter/ui";
import { type KeyboardEvent, useId, useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import type { SkillsBridge, YourSkill } from "../../contract/skills.ts";
import { AGENT_ENGINE_NAMES, type AgentEngine } from "../../sdk/agents.ts";
import type { Problem } from "../../sdk/problems.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { toastError } from "../QuarkPage.tsx";
import { type OpenedSkill, USE_WITH_ALL } from "./skill-parts.tsx";

/** What the person left in a section, kept while one of its skills is open. */
export interface OnlyHeld {
  readonly open: boolean;
  /** The ticked skills, by name. */
  readonly picked: ReadonlySet<string>;
  /** Why skills couldn't move when last asked, by name. */
  readonly kept: ReadonlyMap<string, string>;
  readonly moving: boolean;
}
export const NOTHING_HELD: OnlyHeld = {
  open: false,
  picked: new Set(),
  kept: new Map(),
  moving: false,
};

/** Why a skill stays, in its row. */
const WHY: Readonly<Record<string, string>> = {
  SKILL_EXISTS: "You already have a skill with this name.",
  SKILL_NAME_UNUSABLE:
    "Not every agent accepts this name. Use lowercase letters, numbers and hyphens.",
  SKILL_LINKED: "This is a link to another folder, so it can't move.",
};
const whyOf = ({ code, message }: Problem) => (code && WHY[code]) || `${message}.`;

const count = (many: number) => (many === 1 ? "1 skill" : `${many} skills`);

/** What moving did, said where the person is: Your skills may be out of view. */
export function sayGiven(given: readonly string[], kept: number) {
  const [first] = given;
  if (first === undefined) return void toast.error(`${count(kept)} couldn't move.`);
  const what =
    given.length === 1
      ? `${skillTitle(first)} is now in Your skills`
      : `${count(given.length)} are now in Your skills`;
  toast.success(kept ? `${what}. ${kept} couldn't move.` : what);
}

/** The skills only one agent has, closed at first: opened to read one, as the
 * person's own, or to give some to every agent. */
export function OnlyIn({
  engine,
  rows,
  skills,
  held,
  hold,
  onOpen,
  onGiven,
}: {
  engine: AgentEngine;
  rows: readonly YourSkill[];
  skills: Pick<SkillsBridge, "giveToAll">;
  held: OnlyHeld;
  hold(next: (held: OnlyHeld) => OnlyHeld): void;
  onOpen(skill: OpenedSkill): void;
  /** Skills moved: the list is read again. */
  onGiven(): void;
}) {
  const { open, kept, moving } = held;
  const name = AGENT_ENGINE_NAMES[engine];
  const panel = useId();
  const section = useRef<HTMLElement>(null);
  const picked = rows.filter((row) => held.picked.has(row.name));
  const pick = (names: Iterable<string>) => hold((now) => ({ ...now, picked: new Set(names) }));

  /** The row last ticked: a shift-click ticks from it to the one clicked. */
  const from = useRef<string>(undefined);
  const tick = (row: string, range: boolean) => {
    const on = !held.picked.has(row);
    const names = rows.map((each) => each.name);
    const start = range && from.current !== undefined ? names.indexOf(from.current) : -1;
    const at = names.indexOf(row);
    const touched = start < 0 ? [row] : names.slice(Math.min(start, at), Math.max(start, at) + 1);
    from.current = row;
    pick(
      on
        ? [...held.picked, ...touched]
        : [...held.picked].filter((each) => !touched.includes(each)),
    );
  };

  /** A row in view that stays as others move away, and where on the page it
   * was: the page scrolls by as much as it moved, and not by the browser's
   * own guess at what to hold still. */
  const steady = useRef<{ readonly name: string; readonly top: number }>(undefined);
  const holdStill = (row: string | undefined) => {
    const place = row === undefined ? undefined : placeOf(row);
    // On what scrolls, a fieldset, Chromium leaves it without effect.
    const list = section.current?.closest<HTMLElement>(".skills-page");
    list?.style.setProperty("overflow-anchor", place ? "none" : "auto");
    steady.current = row !== undefined && place ? { name: row, top: place.top } : undefined;
  };
  const placeOf = (row: string) => {
    const page = section.current?.closest(".settings-content");
    const drawn = [...(section.current?.querySelectorAll<HTMLElement>("li") ?? [])].find(
      (each) => each.dataset.name === row,
    );
    return page && drawn
      ? { page, top: drawn.getBoundingClientRect().top + page.scrollTop }
      : undefined;
  };
  const listed = rows.map((row) => row.name).join("/");
  // biome-ignore lint/correctness/useExhaustiveDependencies: other rows listed is what moves them.
  useLayoutEffect(() => {
    const was = steady.current;
    const now = was && placeOf(was.name);
    if (now) now.page.scrollTop += now.top - was.top;
    if (was) holdStill(undefined);
  }, [listed]);

  const giveToAll = async () => {
    const going = picked.map(({ name, revision }) => ({ name, revision }));
    // The first that stays below the bar: what the person is looking at.
    const bar = section.current?.querySelector(".skills-only-bar")?.getBoundingClientRect();
    const stays = rows.find((row) => {
      const place = held.picked.has(row.name) ? undefined : placeOf(row.name);
      return place && place.top - place.page.scrollTop >= (bar?.bottom ?? 0);
    });
    holdStill(stays?.name);
    hold((now) => ({ ...now, moving: true, kept: new Map() }));
    try {
      const stayed = await skills.giveToAll(engine, going);
      hold((now) => ({
        ...now,
        picked: new Set(),
        kept: new Map(stayed.map((each) => [each.name, whyOf(each.problem)])),
      }));
      if (stayed.length === going.length) holdStill(undefined);
      const still = new Set(stayed.map((each) => each.name));
      sayGiven(
        going.map((each) => each.name).filter((each) => !still.has(each)),
        still.size,
      );
    } catch (cause) {
      toastError(cause);
    } finally {
      hold((now) => ({ ...now, moving: false }));
      onGiven();
    }
  };

  return (
    <section ref={section} className="skills-section" aria-labelledby={`${panel}-title`}>
      <div>
        <h3 id={`${panel}-title`} className="skills-section-title">
          <button
            type="button"
            className="skills-only-toggle"
            aria-expanded={open}
            aria-controls={panel}
            onClick={() => hold((now) => ({ ...now, open: !open }))}
          >
            <AgentIcon engine={engine} />
            Only in {name}
            <span className="skills-only-count">{rows.length}</span>
            <Icon name="chevronRight" className="skills-only-turn" />
          </button>
        </h3>
        {open && (
          <p className="skills-section-intro">
            These are in {name}'s own folder. Your other computers don't get them, and most other
            agents don't either.
          </p>
        )}
      </div>
      <div id={panel} hidden={!open}>
        {open && (
          <>
            <div className="skills-only-bar">
              <div className="skills-only-picks">
                <label className="skills-only-tick">
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    ref={(box) => {
                      if (box) box.indeterminate = picked.length > 0 && picked.length < rows.length;
                    }}
                    checked={picked.length === rows.length}
                    disabled={moving}
                    onChange={() =>
                      pick(picked.length === rows.length ? [] : rows.map((row) => row.name))
                    }
                  />
                  {picked.length > 0 ? `${picked.length} selected` : "Select all"}
                </label>
                {picked.length > 0 && (
                  <Button
                    size="sm"
                    variant="primary"
                    busy={moving}
                    onClick={() => void giveToAll()}
                  >
                    {USE_WITH_ALL}
                  </Button>
                )}
              </div>
            </div>
            <ul className="skills-only-rows">
              {rows.map((row) => (
                <Row
                  key={row.name}
                  row={row}
                  why={kept.get(row.name)}
                  ticked={held.picked.has(row.name)}
                  moving={moving}
                  onTick={(range) => tick(row.name, range)}
                  onOpen={() => onOpen({ kind: "yours", name: row.name, only: engine })}
                />
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

function Row({
  row,
  why,
  ticked,
  moving,
  onTick,
  onOpen,
}: {
  row: YourSkill;
  /** Why it couldn't move. */
  why: string | undefined;
  ticked: boolean;
  moving: boolean;
  onTick(range: boolean): void;
  onOpen(): void;
}) {
  const title = skillTitle(row.name);
  const text =
    why ?? (row.state === "ready" ? row.description : "Matter can't read this skill.") ?? "";
  /** Space ticks and Enter opens, on the tick box and the row alike. */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const onBox = event.target instanceof HTMLInputElement;
    if (event.key === "Enter" && onBox) onOpen();
    else if (event.key === " " && !onBox) {
      if (!event.repeat && !moving) onTick(event.shiftKey);
    } else return;
    event.preventDefault();
  };
  return (
    <li className="skills-only-row" data-name={row.name} onKeyDown={onKeyDown}>
      <label className="skills-only-tick">
        <input
          type="checkbox"
          aria-label={`Select ${title}`}
          checked={ticked}
          disabled={moving}
          onChange={({ nativeEvent }) =>
            onTick(nativeEvent instanceof MouseEvent && nativeEvent.shiftKey)
          }
        />
      </label>
      <button type="button" className="skills-only-open" onClick={onOpen}>
        <span className="skills-only-name" title={title}>
          {title}
        </span>
        <span
          className="skills-only-text"
          title={text || undefined}
          data-tone={why ? "warn" : row.state === "ready" ? undefined : "danger"}
        >
          {text}
        </span>
      </button>
    </li>
  );
}
