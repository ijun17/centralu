import { isAssistantKind } from '@cc/protocol/client'
import { memo, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { Ref } from 'react'
import {
  EMPTY_DRAFT,
  composerTarget,
  useStore,
  type ChatAttachment,
  type Draft,
} from '../../store/store.js'
import { approvalCardCovered } from '../approval/ApprovalCard.jsx'
import { CloseIcon, PlusIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { AttachmentStrip } from './chat-rows/attachments.jsx'
import { AutocompleteMenu, suggestionId, useAutocomplete, type Suggestion } from './Autocomplete.jsx'
import { guiCommandFor } from './guiCommands.js'
import { onFirstLine, onLastLine, sentMessages, stepHistory } from './history.js'
import { onFirstVisualLine, onLastVisualLine } from './caret.js'
import { fitComposerHeight } from './composerFit.js'
import { autocompleteKeyAction, isComposerSendKey } from './composerKeys.js'
import { composerFocusAnswer } from './composerFocus.js'
import { composingKey } from '../../app/keys.js'
import { appendPath, isOsFileDrag, readDragPath } from '../files/dragPath.js'
import type { AppLinkDrop } from '../app-frame/dragRelay.js'
import { composerTakes, droppedText, isTextDrag } from './dragLink.js'
import { BOX_TEXT, ComposerCard, SendButton, useCaretInsert } from './ComposerCard.jsx'
import { appDropVerdict, appReachNotice, droppedAppTitle } from './appReachNotice.js'
import { projectLabelOf } from '../../store/names.js'
import { usePlatform } from '../../app/PlatformProvider.js'
import { ComposerFooter } from './ComposerFooter.jsx'
import { EMPTY_CHAT, EMPTY_QUESTIONS } from './empty.js'

export type ComposerDrop = {
  accept: (dt: DataTransfer) => Promise<boolean>
  acceptAppLink: (drop: AppLinkDrop) => boolean
}

let lastTabAt = 0
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') lastTabAt = performance.now()
  }, true)
}
function tabbedRecently(): boolean {
  return performance.now() - lastTabAt < 500
}

export const Composer = memo(function Composer({
  sessionId,
  onMenuOpenChange,
  dropRef,
  framed = true,
}: {
  sessionId: string
  onMenuOpenChange?: (open: boolean) => void
  dropRef?: Ref<ComposerDrop>
  framed?: boolean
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
    (next: ChatAttachment[] | ((prev: ChatAttachment[]) => ChatAttachment[])) => {
      patchDraft((cur) => ({
        ...cur,
        attachments: typeof next === 'function' ? next(cur.attachments) : next,
      }))
    },
    [patchDraft],
  )
  const removeAttachment = useCallback(
    (index: number) => setAttachments((p) => p.filter((_, j) => j !== index)),
    [setAttachments],
  )
  const [caret, setCaret] = useState(0)
  const [composing, setComposing] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { requestSelection, insertDropped } = useCaretInsert(inputRef, setText, setCaret)
  const pressed = useRef(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const focusAsked = useStore((s) => s.composerFocusFor === sessionId)
  const focusCovered = useStore((s) => s.composerFocusFor === sessionId && approvalCardCovered(s, sessionId))
  const focusApproval = useStore((s) => s.composerFocusFor === sessionId && !!s.sessions[sessionId]?.pendingApproval)
  useEffect(() => {
    const input = inputRef.current
    const answer = composerFocusAnswer({
      asked: focusAsked,
      covered: focusCovered,
      approval: focusApproval,
      holder: document.activeElement,
      input,
    })
    if (answer === 'wait') return
    if (answer === 'take') {
      input?.focus({ preventScroll: true })
    }
    if (useStore.getState().composerFocusFor === sessionId) useStore.getState().askComposerFocus(null)
  }, [sessionId, focusAsked, focusCovered, focusApproval])
  const attachFile = useStore((s) => s.attachFile)
  const uploading = useStore((s) => s.uploading[sessionId] ?? 0)
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    fitComposerHeight(el)
  }, [text])


  useLayoutEffect(() => {
    setRecall(null)
  }, [sessionId])

  const platform = usePlatform()
  const [appNotice, setAppNotice] = useState<{ text: string; reason: string } | null>(null)
  const asked = useRef(0)
  useLayoutEffect(() => {
    asked.current++
    setAppNotice(null)
  }, [sessionId])

  const suggestionsId = useId()
  const ac = useAutocomplete({
    sessionId,
    projectId,
    text,
    caret,
    enabled: alive && caret >= 0 && !composing,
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

  const recallHistory = (el: HTMLTextAreaElement, dir: -1 | 1): boolean => {
    if (el.selectionStart !== el.selectionEnd) return false
    const caret = el.selectionStart
    const onEdge =
      dir === -1
        ? onFirstLine(text, caret) && onFirstVisualLine(el)
        : onLastLine(text, caret) && onLastVisualLine(el)
    if (!onEdge) return false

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

  const takeFiles = async (files: FileList | File[] | null) => {
    if (!files || !alive) return false
    let added = false
    for (const f of Array.from(files)) {
      const att = await attachFile(sessionId, f)
      if (att) {
        setAttachments((prev) => [...prev, att])
        added = true
      }
    }
    return added
  }

  const acceptDrop = async (dt: DataTransfer) => {
    const path = readDragPath(dt)
    if (path) {
      setText((prev) => {
        const next = appendPath(prev, path)
        requestSelection({ text: next, caret: next.length })
        return next
      })
      return true
    }
    const types = [...dt.types]
    if (isOsFileDrag(types)) return takeFiles(dt.files)
    if (!isTextDrag(types)) return false
    const dropped = droppedText(dt.getData('text/uri-list'), dt.getData('text/plain'))
    if (!dropped) return false
    insertDropped(dropped)
    return true
  }


  const acceptAppLink = (drop: AppLinkDrop): boolean => {
    const dropped = droppedText(drop.uri, drop.text)
    if (!dropped) return false
    insertDropped(dropped)
    const ask = ++asked.current
    setAppNotice(null)
    const { appId, projectId: appProject } = drop.from
    const here = useStore.getState()
    const verdict = appDropVerdict(drop.from, here.sessions[sessionId]?.machine, here.externalApps, here.machines)
    if (verdict.kind === 'tell') {
      setAppNotice({ text: verdict.text, reason: verdict.reason })
      return true
    }
    platform.apps.reach(sessionId, appId, appProject).then(
      (r) => {
        if (ask !== asked.current || r.reachable) return
        const s = useStore.getState()
        const project = appProject === null ? null : projectLabelOf(s.projects, appProject) || 'another project'
        setAppNotice({ text: appReachNotice(r, droppedAppTitle(s.externalApps, drop.from), project), reason: r.reason })
      },
      () => {},
    )
    return true
  }
  useImperativeHandle(dropRef, () => ({ accept: acceptDrop, acceptAppLink }))

  if (!alive) return null

  return (
    <form
      className={`px-conversation py-3 ${framed ? 'border-t border-line-chrome' : ''}`}
      onSubmit={(e) => {
        e.preventDefault()
        const t = text.trim()
        if (!t && attachments.length === 0) return
        if (uploading > 0) return
        const gui = attachments.length === 0 ? guiCommandFor(t) : null
        if (gui) {
          setRecall(null)
          setDraft(sessionId, EMPTY_DRAFT)
          gui.run({ sessionId })
          return
        }
        setRecall(null)
        setDraft(sessionId, EMPTY_DRAFT)
        asked.current++
        setAppNotice(null)
        void send(sessionId, t, attachments)
      }}
    >
      {(attachments.length > 0 || uploading > 0) && (
        <AttachmentStrip attachments={attachments} uploading={uploading} onRemove={removeAttachment} />
      )}
      {appNotice && (
        <div className="mb-2 flex items-start gap-2 text-sm text-ink-muted" role="status" data-testid="composer-app-notice" data-reason={appNotice.reason}>
          <span className="min-w-0 flex-1">{appNotice.text}</span>
          <button
            type="button"
            className="shrink-0 rounded-sm p-0.5 text-ink-faint hover:text-ink"
            aria-label="Dismiss"
            data-testid="composer-app-notice-dismiss"
            onClick={() => setAppNotice(null)}
          >
            <CloseIcon />
          </button>
        </div>
      )}
      <ComposerCard takes={(types) => composerTakes(types, false)} onDrop={(dt) => void acceptDrop(dt)}>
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
          }}
          onFocus={() => {
            if (pressed.current || tabbedRecently()) void wake(sessionId)
            pressed.current = false
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onChange={(e) => {
            setText(e.target.value)
            setCaret(e.target.selectionStart)
            const st = useStore.getState()
            if (st.sessions[sessionId]?.live === false && !st.wakeError[sessionId]?.reason) void wake(sessionId)
          }}
          onKeyDown={(e) => {
            const composing = composingKey(e.nativeEvent)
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
            if (!composing && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              if (recallHistory(e.currentTarget, e.key === 'ArrowUp' ? -1 : 1)) {
                e.preventDefault()
                return
              }
            }
            const sendKey = { key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, composing }
            if (isComposerSendKey(sendKey, sendWithModifierEnter)) {
              e.preventDefault()
              e.currentTarget.form?.requestSubmit()
            }
          }}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files)
            if (files.length > 0) {
              e.preventDefault()
              void takeFiles(files)
            }
          }}
          placeholder={
            target === 'answer'
              ? 'Type your answer to the question'
              : target === 'drops'
                ? 'Sending starts a new turn and drops the question card — answer on the card instead'
                : 'Type a message'
          }
          data-testid="prompt-input"
          aria-haspopup="listbox"
          aria-expanded={ac.open}
          aria-controls={ac.open ? suggestionsId : undefined}
          aria-activedescendant={ac.open && ac.items[ac.index] ? suggestionId(suggestionsId, ac.index) : undefined}
          data-composer-session={sessionId}
        />
        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          data-testid="attach-input"
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? [])
            e.currentTarget.value = ''
            void takeFiles(files)
          }}
        />
        <IconButton
          label="Attach file"
          onClick={() => fileRef.current?.click()}
          testId="attach-open"
          placement="top"
          className="shrink-0"
        >
          <PlusIcon size={15} />
        </IconButton>
        <SendButton disabled={(!text.trim() && attachments.length === 0) || uploading > 0} testId="send" />
      </ComposerCard>
      <ComposerFooter sessionId={sessionId} onMenuOpenChange={onMenuOpenChange} />
    </form>
  )
})
