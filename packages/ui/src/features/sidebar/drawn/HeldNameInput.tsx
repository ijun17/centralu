import { useStore } from '../../../store/store.js'
import { SessionNameInput } from '../rows/SessionNameInput.jsx'
import { endRenaming, hold, useHeldUi } from './held.js'

export function HeldNameInput({ id, name }: { id: string; name: string }) {
  return (
    <SessionNameInput
      id={id}
      initial={name}
      draft={useHeldUi.getState().draft}
      onDraft={(draft) => hold({ draft })}
      onDone={(next) => {
        endRenaming()
        if (next && next !== name) void useStore.getState().rename(id, next)
      }}
    />
  )
}
