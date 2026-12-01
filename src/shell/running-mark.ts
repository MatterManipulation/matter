/** The named mutex Matter's main holds while it runs on Windows, which the
 * installer waits on before it replaces the app (`scripts/installer.nsh`,
 * which builds it from electron-builder's APP_ID): only main holds it, so
 * Matter.exe run as Node, an outside agent's bridge, keeps running through
 * an install. tests/running-mark.test.ts keeps the two the same. */
export const runningMarkName = (appId: string) => `Local\\${appId}.main`;
