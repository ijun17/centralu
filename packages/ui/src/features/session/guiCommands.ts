import { useStore } from '../../store/store.js'

export type GuiCommand = {
  name: string
  description: string
  run: (ctx: { sessionId: string | null }) => void
  needsSession?: boolean
}

export const GUI_COMMANDS: GuiCommand[] = [
  {
    name: 'usage',
    description: 'Plan limits & rate windows',
    run: () => useStore.getState().toggleUsage(true),
  },
  {
    name: 'model',
    description: 'Model, effort, permissions — this session',
    run: ({ sessionId }) => sessionId && useStore.getState().requestSettingsMenu(sessionId),
    needsSession: true,
  },
  {
    name: 'settings',
    description: 'Centralu settings',
    run: () => useStore.getState().toggleSettings(true),
  },
]

export function guiCommandFor(text: string, hasSession = true): GuiCommand | null {
  const m = /^\/([a-z][a-z-]*)$/.exec(text.trim())
  return m ? (GUI_COMMANDS.find((c) => c.name === m[1] && (hasSession || !c.needsSession)) ?? null) : null
}
