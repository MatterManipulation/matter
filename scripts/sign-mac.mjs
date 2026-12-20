// electron-builder's custom mac.sign hook (resolved via package.json build.mac.sign).
import { runMacSign } from "./sign-mac.ts";

export default async function signMac(opts) {
  return runMacSign(opts);
}
