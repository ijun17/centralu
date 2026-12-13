import { isNewerVersion } from '@cc/protocol'

export const MAIL_SWITCH_VERSION = '0.1.0-beta.46'

export function rollbackCrossesMailSwitch(current: string, previous: string): boolean {
  return !isNewerVersion(MAIL_SWITCH_VERSION, current) && isNewerVersion(MAIL_SWITCH_VERSION, previous)
}

export function mailSwitchRollbackText(machine: string, previous: string, current: string): string {
  return `${machine} cannot go back to Centralu ${previous}: since ${current} its mail is kept in a form ${previous} cannot read, so mail waiting there would never arrive. Update it instead.`
}
