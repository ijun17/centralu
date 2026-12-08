/** A minute and an hour in milliseconds, defined once for every file that counts time in them */
export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS

/** The start of the hour `at` falls in (milliseconds since the epoch, UTC hours) */
export const hourFloor = (at: number): number => Math.floor(at / HOUR_MS) * HOUR_MS
