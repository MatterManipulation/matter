/** Matter's app ID: its bundle ID on a Mac, its `.desktop` file base name and
 * `StartupWMClass` on Linux, and on Windows the Application User Model ID that
 * ties its notifications to the Start menu shortcut and prefixes its
 * installer's running mutex (`runningMarkName`). electron-builder reads it from
 * package.json's build.appId, which a test keeps equal to this. */
export const MATTER_APP_ID = "com.mattermanipulation.app";

/** The app ID an unpackaged (development) run uses on Windows and Linux so its
 * notifications, launcher grouping and badge stay separate from an installed Matter. */
export const MATTER_DEV_APP_ID = `${MATTER_APP_ID}.dev`;

/** The Windows AppUserModelID for this run: the installed ID when packaged,
 * and the development ID when running from a checkout. */
export const appUserModelId = (packaged: boolean) => (packaged ? MATTER_APP_ID : MATTER_DEV_APP_ID);

/** The Linux `.desktop` entry name for this run (`app.setDesktopName` and
 * `package.json`'s `desktopName`): the installed ID when packaged, and the
 * development ID when running from a checkout. */
export const desktopNameFor = (packaged: boolean) => `${appUserModelId(packaged)}.desktop`;

/** Matter's name as an app, which main gives Electron. electron-builder reads
 * it from package.json's build.productName, which a test keeps equal to this. */
export const MATTER_PRODUCT_NAME = "Matter";
