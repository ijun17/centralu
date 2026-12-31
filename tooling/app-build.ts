import { PURE_CALLS } from './pure-calls.mjs'

export const APP_BUILD = { cssTarget: 'safari15', rolldownOptions: { treeshake: { manualPureFunctions: PURE_CALLS } } }
