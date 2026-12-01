// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

/** How long a turn or subagent's work has run or took, in words: `47s`, `2m 13s`, `1h 2m`. */
export function tookTime(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

/** `tookTime` where there is no room for seconds past a minute: `47s`, `2m`, `1h 2m`. */
export function shortTookTime(ms: number): string {
  return tookTime(ms < 60_000 ? ms : Math.floor(ms / 60_000) * 60_000);
}
