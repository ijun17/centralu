/** A minute, an hour and a day in milliseconds. Defined only here: no other file defines its own unit */
export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

/** The start of the hour `at` falls in (milliseconds since the epoch, UTC hours) */
export const hourFloor = (at: number): number => Math.floor(at / HOUR_MS) * HOUR_MS
