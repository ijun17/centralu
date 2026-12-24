import type { Pty, PtyExit } from './pty-slot.js'

export function onShellExit(pty: Pty, report: (e: PtyExit) => void): void
