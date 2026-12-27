import { useCallback, useContext, useLayoutEffect, useState } from "react";
import { BesideContext } from "../gluons/beside.ts";
import { LargeContext } from "../gluons/large.ts";
import type { ListWaits, TellWaits } from "../gluons/waits.ts";

/** Out of view, what waits for the person: how many items, and the nearest
 * list holding one, above the view or below it. */
export interface WaitsOutOfView {
  count: number;
  up: boolean;
  list: HTMLElement;
}

const same = (a: ListWaits, b: ListWaits) =>
  a.onScreen === b.onScreen &&
  a.element === b.element &&
  a.waiting.length === b.waiting.length &&
  a.waiting.every((key, at) => key === b.waiting[at]);

/**
 * What the conversation's lists of held items tell it of what waits for the
 * person (`WaitsContext`), and of that, what is out of view: an item counts
 * once however many lists hold it, while no list holding it is on screen and
 * it is not shown beside or large.
 */
export function useWaitsOutOfView() {
  const [told, setTold] = useState<ReadonlyMap<string, ListWaits>>(new Map());
  const tell = useCallback<TellWaits>(
    (id, now) =>
      setTold((before) => {
        const was = before.get(id);
        if (now ? was && same(was, now) : !was) return before;
        const next = new Map(before);
        if (now) next.set(id, now);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const beside = useContext(BesideContext)?.shown;
  const large = useContext(LargeContext)?.shown;
  const [waits, setWaits] = useState<WaitsOutOfView>();
  // Where each list is, read as what was told changes: a list crosses the
  // view's edge only by telling that it came on screen or left it.
  useLayoutEffect(() => {
    const lists = [...told.values()];
    const seen = new Set(lists.flatMap((list) => (list.onScreen ? list.waiting : [])));
    const counts = (key: string) => !seen.has(key) && key !== beside && key !== large;
    const away = lists.filter((list) => !list.onScreen && list.waiting.some(counts));
    const count = new Set(away.flatMap((list) => list.waiting.filter(counts))).size;
    const view = away[0]?.element.closest(".conversation-transcript")?.getBoundingClientRect();
    if (!count || !view) return setWaits(undefined);
    const nearest = away
      .map(({ element }) => {
        const box = element.getBoundingClientRect();
        const up = box.top < view.top;
        return { list: element, up, far: up ? view.top - box.bottom : box.top - view.bottom };
      })
      .reduce((near, each) => (each.far < near.far ? each : near));
    setWaits({ count, up: nearest.up, list: nearest.list });
  }, [told, beside, large]);
  return { tell, waits };
}
