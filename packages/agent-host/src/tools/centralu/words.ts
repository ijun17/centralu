import { shown, type Projects } from '../../sessions/app-lookup.js'

/** A list's closing line when a linked machine is not connected: what it keeps is not in the list, and the list must not read as complete */
export function awayLine(all: Projects, what: string): string[] {
  if (all.away === null) return [`The linked machines could not be read just now, so ${what} on them may be missing.`]
  return all.away.length ? [`Not listed: ${what} on ${all.away.map(shown).join(', ')}, which ${all.away.length === 1 ? 'is' : 'are'} not connected just now.`] : []
}

/** What a remembered consent of one project reaching another allows, in words */
export function consentWords(kind: 'delegate' | 'apps' | 'agents'): string {
  return kind === 'delegate' ? 'start sessions in' : kind === 'apps' ? 'attach the apps of' : 'start agents in'
}
