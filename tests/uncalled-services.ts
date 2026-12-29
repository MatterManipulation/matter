// Matter's own services beneath `hostPortsLayer` that its `OwnAgents` port never calls.
import * as Layer from "effect/Layer";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { QuietTurns } from "../src/server/attention.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WebDesk } from "../src/server/desks.ts";
import { ForksInProgress } from "../src/server/forks-in-progress.ts";
import { MainNews } from "../src/server/main-news.ts";
import { Palettes } from "../src/server/palette.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { Scheduler } from "../src/server/scheduler.ts";
import { WebRoutes } from "../src/server/web-routes.ts";
import { Windows } from "../src/server/window-handlers.ts";

/** For a test of `OwnAgents` alone: it gives the home, the quarks and the agent. */
export const uncalledServices = Layer.mergeAll(
  MainNews.layer,
  Layer.succeed(QuietTurns, {} as QuietTurns["Service"]),
  Layer.succeed(Scheduler, {} as Scheduler["Service"]),
  Layer.succeed(ForksInProgress, {} as ForksInProgress["Service"]),
  Layer.succeed(EndpointAccess, {} as EndpointAccess["Service"]),
  Layer.succeed(Confirmations, {} as Confirmations["Service"]),
  Layer.succeed(QuarkSecrets, {} as QuarkSecrets["Service"]),
  Layer.succeed(WebDesk, {} as WebDesk["Service"]),
  Layer.succeed(WebRoutes, {} as WebRoutes["Service"]),
  Layer.succeed(QuarkNotices, {} as QuarkNotices["Service"]),
  Layer.succeed(Windows, {} as Windows["Service"]),
  Layer.succeed(Palettes, {} as Palettes["Service"]),
);
