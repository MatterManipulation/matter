import * as Effect from "effect/Effect";
import { Connection } from "../door/connection.ts";
import type { Answers } from "../door/dispatch.ts";
import { ThisComputer } from "../home/computer.ts";
import { Computers } from "./computers.ts";
import { FoundComputers } from "./found-computers.ts";

/**
 * Who this computer is, in every connection's first frame, and Settings →
 * Connections: its name and icon, which the person gives it, the computers this one reaches, adding one from its pairing
 * link, in a sheet of its own or one an agent asked for, whose closing
 * ends that ask, forgetting one, a socket's ticket for one, the name one
 * told the page it took, which side of one on another release is older,
 * and its update; and the person's own computers found on their Tailscale
 * network while Add a computer shows, and adding one of them with no link
 * (a knock), only at the person's press.
 * Naming this computer and picking its icon (`rename`, `icon`) act on the
 * server (`where: "server"`), so a paired device can ask them too; the rest
 * of `matter.computers.*` stay `where: "desktop"`, so a device paired here
 * isn't offered the computers this one reaches and can't buy a ticket or a
 * file with the sessions it keeps there.
 */
export function registerComputersIpc(door: Answers<ThisComputer | Computers | FoundComputers>) {
  door.read(
    "matter.computer",
    ThisComputer.use((self) => self.now),
  );
  door.answer("matter.computers.rename", (name) =>
    ThisComputer.use((self) => self.change({ name })),
  );
  door.answer("matter.computers.icon", (icon) => ThisComputer.use((self) => self.change({ icon })));
  door.answer("matter.computers.snapshot", () => Computers.use((computers) => computers.view));
  // Added in the sheet shown for an agent's ask, that agent hears it.
  door.answer("matter.computers.add", (link, code, ask, pairs) =>
    Computers.use((computers) => computers.add(link, code, ask, pairs)),
  );
  door.answer("matter.computers.knock", (peer, code, ask, expects) =>
    Effect.gen(function* () {
      const { origin, name } = yield* (yield* FoundComputers).at(peer);
      return yield* (yield* Computers).knock(
        origin,
        name,
        code,
        ask,
        expects === null ? undefined : { id: expects, name },
      );
    }),
  );
  door.answer("matter.computers.knockAt", (peer) =>
    Effect.map(
      FoundComputers.use((found) => found.at(peer)),
      ({ peer: named, name }) => ({ peer: named, name }),
    ),
  );
  door.answer("matter.computers.found", () => FoundComputers.use((found) => found.view));
  // The person's press on Allow access: never an agent's.
  door.answer("matter.computers.letIn", (id) => Computers.use((computers) => computers.letIn(id)));
  // Add a computer shows, or closes, in a page of this connection: while it
  // shows, the person's Tailscale network is looked at.
  door.answer("matter.computers.addShown", (ask) =>
    Effect.gen(function* () {
      const connection = yield* Connection;
      yield* (yield* Computers).sheetShown(connection, ask);
      yield* (yield* FoundComputers).showing(connection, true);
    }),
  );
  door.answer("matter.computers.addClosed", (ask) =>
    Effect.gen(function* () {
      const connection = yield* Connection;
      yield* (yield* Computers).sheetClosed(connection, ask);
      yield* (yield* FoundComputers).showing(connection, false);
    }),
  );
  door.answer("matter.computers.addDeclined", (ask, why) =>
    Computers.use((computers) => computers.sheetDeclined(ask, why)),
  );
  door.answer("matter.computers.remove", (id) =>
    Computers.use((computers) => computers.remove(id)),
  );
  door.answer("matter.computers.turn", (id, on) =>
    Computers.use((computers) => computers.turn(id, on)),
  );
  door.answer("matter.computers.ticket", (id) =>
    Computers.use((computers) => computers.ticket(id)),
  );
  door.answer("matter.computers.behind", (id) =>
    Computers.use((computers) => computers.behind(id)),
  );
  door.answer("matter.computers.named", (id) => Computers.use((computers) => computers.named(id)));
  door.answer("matter.computers.lost", (id, why, underWay) =>
    Computers.use((computers) => computers.lost(id, why, underWay)),
  );
  door.answer("matter.computers.update", (id, from, to) =>
    Computers.use((computers) => computers.update(id, from, to)),
  );
  door.answer("matter.computers.pressFor", (id, to) =>
    Computers.use((computers) => computers.pressFor(id, to)),
  );
}
