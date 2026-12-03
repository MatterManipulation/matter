import { useEffect, useState } from "react";
import {
  type Offer,
  offer,
  SYSTEM_NAME,
  type System,
  systemOf,
  uploadedOf,
} from "../../platform.ts";

/** What Chromium tells a page about the machine; other browsers have none of it. */
interface UserAgentData {
  platform?: string;
  getHighEntropyValues?(hints: string[]): Promise<{ architecture?: string }>;
}

function visitor(): { system: System | undefined; data: UserAgentData | undefined } {
  const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
  const system = systemOf({
    userAgent: navigator.userAgent,
    platform: data?.platform,
    touch: navigator.maxTouchPoints > 1,
  });
  return { system, data };
}

type Found = { state: "asking" } | { state: "failed" } | { state: "ready"; offer: Offer };

/** The builds to offer, once the page has asked which are uploaded and the
 * browser which chip it runs on. An ask that fails says so, and can be
 * asked again. */
function ask(): Promise<Found> {
  const { system, data } = visitor();
  const uploaded = fetch("/download/").then(async (response) => {
    if (!response.ok) throw new Error(`${response.status}`);
    return uploadedOf(await response.json());
  });
  const chip = Promise.resolve(data?.getHighEntropyValues?.(["architecture"])).then(
    (values) => values?.architecture,
    () => undefined,
  );
  return Promise.all([uploaded, chip]).then(
    ([builds, architecture]): Found => ({
      state: "ready",
      offer: offer(builds, system, architecture),
    }),
    (): Found => ({ state: "failed" }),
  );
}

/** One ask for the page, whichever parts of it offer builds. */
let asked: Promise<Found> | undefined;

function useOffer(): { found: Found; retry(): void } {
  const [found, setFound] = useState<Found>({ state: "asking" });
  useEffect(() => {
    asked ??= ask();
    void asked.then(setFound);
  }, []);
  const retry = () => {
    setFound({ state: "asking" });
    asked = ask();
    void asked.then(setFound);
  };
  return { found, retry };
}

/** What the Android app is, wherever the page offers it: it is no Matter of its own. */
const ANDROID_APP = "Opens the Matter on your computer";

/** The hero's button: the build for the visitor's machine, or the list of all. */
export function HeroDownload() {
  const { found } = useOffer();
  const main = found.state === "ready" ? found.offer.main : undefined;
  return (
    <div className="hero-get">
      <a
        className="matter-button site-button"
        data-variant="primary"
        data-size="large"
        href={main ? `/download/${main.platform}` : "#get"}
      >
        {main ? `Download for ${SYSTEM_NAME[main.system]}` : "Download Matter"}
      </a>
      <a className="matter-button site-button" data-size="large" href="/docs">
        Read the docs
      </a>
      <p className="hero-builds">
        {main ? (
          <>
            {main.system === "android" ? `${ANDROID_APP} · Needs Tailscale` : main.chip}
            {main.system === "linux" && " .deb"} · <a href="#get">Other systems and chips</a>
          </>
        ) : (
          <a href="#get">macOS, Windows and Linux</a>
        )}
      </p>
    </div>
  );
}

/** Every uploaded build by system, the visitor's first. */
export function Builds() {
  const { found, retry } = useOffer();
  if (found.state === "asking")
    return (
      <p className="get-note" role="status">
        Finding the builds…
      </p>
    );
  if (found.state === "failed")
    return (
      <p className="get-note" data-problem="" role="alert">
        The builds couldn't be listed.
        <button type="button" className="matter-button site-button" onClick={retry}>
          Try again
        </button>
      </p>
    );
  const ready = found.offer;
  const androidAvailable = ready.systems.some(({ system }) => system === "android");
  return (
    <>
      {ready.systems.length ? (
        <ul className="get-systems">
          {ready.systems.map(({ system, builds }) => (
            <li key={system} className="site-window get-system">
              <h3>{SYSTEM_NAME[system]}</h3>
              <div className="get-chips">
                {builds.map((build) => (
                  <a
                    key={build.platform}
                    className="matter-button site-button"
                    data-variant={ready.main?.platform === build.platform ? "primary" : undefined}
                    href={`/download/${build.platform}`}
                  >
                    {build.chip ?? "Download APK"}
                  </a>
                ))}
              </div>
              {system === "linux" && <OtherDistributions builds={builds} />}
              {system === "android" && (
                <p>
                  {ANDROID_APP}. It needs that Matter, and Tailscale on the computer and the phone.{" "}
                  <a href="/docs/start/install#android">Install and pair it</a>
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="get-note">No builds are up yet.</p>
      )}
      <p className="get-note">
        {androidAvailable
          ? "The iPhone app is coming soon."
          : "Android and iPhone apps are coming soon."}
      </p>
    </>
  );
}

/** Linux's chips get the .deb, for Debian, Ubuntu and their family; under
 * them, the tarball that runs on any distribution, for each chip it's up for. */
function OtherDistributions({ builds }: { builds: Offer["systems"][number]["builds"] }) {
  const tarballs = builds.flatMap((build) =>
    build.others.map((download) => ({ chip: build.chip, download })),
  );
  if (!tarballs.length) return null;
  return (
    <p>
      For Debian, Ubuntu and their family. Other distributions:{" "}
      {tarballs.map(({ chip, download }, index) => (
        <span key={download.key}>
          {index > 0 && " · "}
          <a href={`/download/${download.key}`}>tarball for {chip}</a>
        </span>
      ))}
    </p>
  );
}
