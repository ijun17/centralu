import { useCallback, useEffect, useRef, useState } from 'react'
import type { MiniappFrameMessage } from '../miniapp-frame/MiniappFrame.jsx'
import { messageText, type MessageAskState } from './MessageAsk.jsx'

export function useMessageAsk() {
  const [ask, setAsk] = useState<MessageAskState | null>(null)
  const askRef = useRef<MessageAskState | null>(null)
  const take = useCallback(() => {
    const a = askRef.current
    askRef.current = null
    setAsk(null)
    return a
  }, [])
  const settle = useCallback((sent: boolean) => take()?.resolve(sent), [take])
  const onMessage = useCallback(
    (m: MiniappFrameMessage) =>
      new Promise<boolean>((resolve) => {
        const { text, dropped } = messageText(m.content)
        if (!text) return resolve(false)
        askRef.current?.resolve(false)
        const next = { text, dropped, resolve }
        askRef.current = next
        setAsk(next)
      }),
    [],
  )
  useEffect(() => () => settle(false), [settle])
  return { ask, onMessage, take, settle }
}
