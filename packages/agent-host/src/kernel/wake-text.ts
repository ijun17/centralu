const WAKE = new RegExp(
  String.raw`<system-reminder>\s*\[SYSTEM NOTIFICATION - NOT USER INPUT\]\s*This is Centralu's mailbox, NOT a message from the person\.[\s\S]*?</system-reminder>` +
    String.raw`(?:\s*\nMessage [^\n]*?; the person (?:wrote|did not write) it:(?:\r?\n>[^\n]*)*)*`,
  'g',
)

export function stripMailWakes(text: string): string {
  return text.replace(WAKE, '')
}
