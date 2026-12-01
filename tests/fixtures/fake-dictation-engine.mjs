// A stand-in for the speech engine's process: it says this machine has no
// build of the speech library, then runs on until it is ended.
process.send?.({ type: "native", ok: false, why: "missing" });
setInterval(() => {}, 1_000);
