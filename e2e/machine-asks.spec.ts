import { machineAsksTests } from './fixtures/machine-asks.js'

/**
 * A linked machine's switches that reach across, and the card for an ask from one of its sessions (#550). The scenarios live in
 * fixtures/machine-asks.ts, which machine-asks-webkit.spec.ts runs again in WebKit.
 */
machineAsksTests()
