import { useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import type { OpenRowMenu } from '../../../components/RowMenu.jsx'

export type RowsUi = {
  renaming: string | null
  setRenaming: (id: string | null) => void
  sessionMenu: OpenRowMenu | null
  setSessionMenu: Dispatch<SetStateAction<OpenRowMenu | null>>
  setHandingOff: (id: string | null) => void
  setConfirming: (id: string | null) => void
}

export function useRowsUi() {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [handingOff, setHandingOff] = useState<string | null>(null)
  const [sessionMenu, setSessionMenu] = useState<OpenRowMenu | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const rows: RowsUi = useMemo(() => ({ renaming, setRenaming, sessionMenu, setSessionMenu, setHandingOff, setConfirming }), [renaming, sessionMenu])
  return { rows, dialogs: { confirming, setConfirming, handingOff, setHandingOff } }
}
