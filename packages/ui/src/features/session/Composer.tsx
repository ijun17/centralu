import { isAssistantKind } from '@cc/protocol/client'
import { memo, useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { Ref } from 'react'
import {
  EMPTY_DRAFT,
  composerTarget,
  useStore,
  type ChatAttachment,
  type Draft,
} from '../../store/store.js'
import { AttachmentStrip } from './attachments.jsx'
import { pasteFiles, useFileAttach } from './FileAttach.jsx'
import { AttachButton } from './TextComposer.jsx'
import { AutocompleteMenu, suggestionId, useAutocomplete, type Suggestion } from './Autocomplete.jsx'
import { guiCommandFor } from './guiCommands.js'
import { onFirstLine, onLastLine, sentMessages, stepHistory } from './history.js'
import { visualLine, type CaretStep } from './caret.js'
import { fitComposerHeight } from './composerFit.js'
import { autocompleteKeyAction, isComposerSendKey } from './composerKeys.js'
import { useComposerFocus } from './composerFocus.js'
import { composingKey, isPlainEscape } from '../../app/keys.js'
import { composerTakes } from './dragLink.js'
import { BOX_TEXT, ComposerCard } from './ComposerCard.jsx'
import { ReplyStrip } from './ReplyStrip.jsx'
import { SendOrStop } from './SendOrStop.jsx'
import { useComposerDrop, type ComposerDrop } from './useComposerDrop.jsx'
import { ComposerFooter } from './ComposerFooter.jsx'
import { useReplying } from './useReply.js'
import { useSecretRow } from './useSecretRow.jsx'
import { EMPTY_CHAT, EMPTY_QUESTIONS } from './empty.js'

let lastTabAt = 0
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') lastTabAt = performance.now()
  }, true)
}
function tabbedRecently(): boolean {
  return performance.now() - lastTabAt < 500
}

const PLACEHOLDER = {
  answer: 'Type your answer to the question',
  drops: 'Sending starts a new turn and drops the question card — answer on the card instead',
  none: 'Type a message',
}

export const Composer = memo(function Composer({
  sessionId,
  onMenuOpenChange,
  dropRef,
}: {
  sessionId: string
  onMenuOpenChange?: (open: boolean) => void
  dropRef?: Ref<ComposerDrop>
}) {
  const target = useStore((s) =>
    composerTarget(s.sessions[sessionId]?.pendingQuestions ?? EMPTY_QUESTIONS, (s.drafts[sessionId]?.attachments.length ?? 0) > 0),
  )

  const alive = useStore((s) => !!s.sessions[sessionId])
  const projectId = useStore((s) => s.sessions[sessionId]?.projectId ?? '')
  const isAssistant = useStore((s) => isAssistantKind(s.sessions[sessionId]?.kind))
  const send = useStore((s) => s.send)
  const wake = useStore((s) => s.wake)
  const sendWithModifierEnter = useStore((s) => s.prefs.sendWithModifierEnter)
  const draft = useStore((s) => s.drafts[sessionId] ?? EMPTY_DRAFT)
  const setDraft = useStore((s) => s.setDraft)

  const [recall, setRecall] = useState<{ at: number; text: string } | null>(null)
  const text = recall ? recall.text : draft.text
  const attachments = draft.attachments

  const patchDraft = useCallback(
    (patch: (cur: Draft) => Draft) => {
      setDraft(sessionId, patch(useStore.getState().drafts[sessionId] ?? EMPTY_DRAFT))
    },
    [sessionId, setDraft],
  )
  const setText = useCallback(
    (next: string | ((prev: string) => string)) => {
      if (recall) {
        setRecall({ ...recall, text: typeof next === 'function' ? next(recall.text) : next })
        return
      }
      patchDraft((cur) => ({ ...cur, text: typeof next === 'function' ? next(cur.text) : next }))
    },
    [patchDraft, recall],
  )
  const setAttachments = useCallback(
    (next: (prev: ChatAttachment[]) => ChatAttachment[]) => patchDraft((cur) => ({ ...cur, attachments: next(cur.attachments) })),
    [patchDraft],
  )
  const { uploading, take: takeFiles, remove: removeAttachment } = useFileAttach(sessionId, sessionId, attachments, setAttachments)
  const [caret, setCaret] = useState(0)
  const [composing, setComposing] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { mail, answered, secrets, sending, empty, close, send: reply } = useReplying(sessionId, inputRef, !text.trim() && attachments.length === 0 && uploading === 0)
  const secret = useSecretRow(inputRef, secrets)
  const blocked = (empty && !uploading) || uploading > 0 || sending
  const { accept: acceptDrop, notice: appNotice, clearNotice, requestSelection } = useComposerDrop({ sessionId, inputRef, setText, takeFiles: alive ? takeFiles : undefined, onCaret: setCaret, dropRef })
  useComposerFocus(sessionId, inputRef)
  const pressed = useRef(false)
  const stepped = useRef<CaretStep | null>(null)
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    fitComposerHeight(el)
  }, [text])


  useLayoutEffect(() => {
    setRecall(null)
  }, [sessionId])

  const suggestionsId = useId()
  const ac = useAutocomplete({
    sessionId,
    projectId,
    text,
    caret,
    enabled: alive && !mail && caret >= 0 && !composing,
    atSource: isAssistant ? 'sessions' : 'files',
  })

  const pick = (item: Suggestion) => {
    const gui = item.value.endsWith(' ') ? null : guiCommandFor(item.value)
    if (gui) {
      setRecall(null)
      setDraft(sessionId, EMPTY_DRAFT)
      gui.run({ sessionId })
      return
    }
    const next = ac.apply(item)
    requestSelection(next)
    setText(next.text)
  }

  const recallHistory = (el: HTMLTextAreaElement, dir: -1 | 1, before: CaretStep | null): boolean => {
    if (el.selectionStart !== el.selectionEnd) return false
    const caret = el.selectionStart
    const line = visualLine(el, before)
    const onEdge =
      dir === -1
        ? onFirstLine(text, caret) && (line?.first ?? true)
        : onLastLine(text, caret) && (line?.last ?? true)
    if (!onEdge) {
      stepped.current = line && { top: line.top, dir }
      return false
    }

    const step = stepHistory({
      history: sentMessages(useStore.getState().chat[sessionId] ?? EMPTY_CHAT),
      at: recall?.at ?? null,
      dir,
    })
    if (step.kind === 'none') return false

    const next = step.kind === 'draft' ? draft.text : step.text
    requestSelection({ text: next, caret: next.length })
    setRecall(step.kind === 'draft' ? null : { at: step.at, text: step.text })
    return true
  }

  if (!alive) return null

  return (
    <form
      className="px-conversation pb-3"
      {...secret.heldKeyStays}
      onSubmit={(e) => {
        e.preventDefault()
        if (blocked) return
        const t = text.trim()
        if (mail) {
          if (reply(mail, t, attachments)) setRecall(null)
          return
        }
        const gui = attachments.length === 0 ? guiCommandFor(t) : null
        if (gui) {
          setRecall(null)
          setDraft(sessionId, EMPTY_DRAFT)
          gui.run({ sessionId })
          return
        }
        setRecall(null)
        setDraft(sessionId, EMPTY_DRAFT)
        clearNotice()
        void send(sessionId, t, attachments)
      }}
    >
      <ComposerCard
        takes={composerTakes}
        onDrop={(dt, on) => {
          if (secret.takesDrop(dt, on)) void acceptDrop(dt)
        }}
        onKeyDown={(e) => {
          if (!mail || !isPlainEscape(e.nativeEvent)) return
          e.preventDefault()
          e.stopPropagation()
          close()
        }}
        strip={<ReplyStrip key={sessionId} mail={mail} answered={answered} onClose={close} />}
        footer={<ComposerFooter sessionId={sessionId} onMenuOpenChange={onMenuOpenChange} />}
        buttons={
          <>
            <AttachButton take={takeFiles} onSecret={mail ? secret.open : undefined} />
            <SendOrStop sessionId={sessionId} empty={empty} blocked={blocked} testId={mail ? 'mail-send' : 'send'} />
          </>
        }
      >
        <AttachmentStrip attachments={attachments} uploading={uploading} onRemove={secret.thenWrite(removeAttachment)} secrets={secret.marks} />
        {secret.row}
        {appNotice}
        {ac.open && (
          <AutocompleteMenu
            listId={suggestionsId}
            items={ac.items}
            index={ac.index}
            loading={ac.loading}
            note={ac.note}
            kind={ac.kind}
            onPick={pick}
          />
        )}
        <textarea
          ref={inputRef}
          className={BOX_TEXT}
          rows={1}
          value={text}
          onPointerDown={() => {
            pressed.current = true
            stepped.current = null
          }}
          onFocus={() => {
            if (!mail && (pressed.current || tabbedRecently())) void wake(sessionId)
            pressed.current = false
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onChange={(e) => {
            setText(e.target.value)
            setCaret(e.target.selectionStart)
            const st = useStore.getState()
            if (!mail && st.sessions[sessionId]?.live === false && !st.wakeError[sessionId]?.reason) void wake(sessionId)
          }}
          onKeyDown={(e) => {
            const composing = composingKey(e.nativeEvent)
            const before = stepped.current
            stepped.current = null
            if (ac.open && !composing) {
              const action = autocompleteKeyAction(e)
              if (action === 'down') return (e.preventDefault(), ac.move(1))
              if (action === 'up') return (e.preventDefault(), ac.move(-1))
              if (action === 'close') return (e.preventDefault(), setCaret(-1))
              if (action === 'pick') {
                if (ac.stale) return void e.preventDefault()
                const item = ac.items[ac.index]
                if (item) {
                  e.preventDefault()
                  pick(item)
                  return
                }
              }
            }
            if (!mail && !composing && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              if (recallHistory(e.currentTarget, e.key === 'ArrowUp' ? -1 : 1, before)) {
                e.preventDefault()
                return
              }
              if (e.altKey || e.ctrlKey || e.metaKey) stepped.current = null
            }
            const sendKey = { key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, composing }
            if (isComposerSendKey(sendKey, sendWithModifierEnter)) {
              e.preventDefault()
              e.currentTarget.form?.requestSubmit()
            }
          }}
          onPaste={(e) => pasteFiles(e, takeFiles)}
          placeholder={mail ? 'Reply' : PLACEHOLDER[target]}
          aria-label={mail ? 'Your reply' : undefined}
          data-testid={mail ? 'mail-reply' : 'prompt-input'}
          aria-haspopup="listbox"
          aria-expanded={ac.open}
          aria-controls={ac.open ? suggestionsId : undefined}
          aria-activedescendant={ac.open && ac.items[ac.index] ? suggestionId(suggestionsId, ac.index) : undefined}
          data-composer-session={sessionId}
        />
      </ComposerCard>
    </form>
  )
})
