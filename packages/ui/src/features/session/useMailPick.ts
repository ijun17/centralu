import { useState } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'

export function useMailPick(m: Pick<MailItem, 'id' | 'choices'>): { picked: number | null; pick: (choice: string) => void } {
  const answer = useStore((s) => s.answerMail)
  const [picked, setPicked] = useState<number | null>(null)
  const pick = (choice: string) => {
    if (picked !== null) return
    const n = (m.choices?.indexOf(choice) ?? -1) + 1
    setPicked(n)
    void answer(m.id, choice, n).then((ok) => ok || setPicked(null))
  }
  return { picked, pick }
}
