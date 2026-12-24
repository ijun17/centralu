import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { isPlainEscape } from '../../app/keys.js'
import { IconButton } from '../../components/IconButton.jsx'
import { PlusIcon } from '../../components/icons.jsx'
import { Menu, MenuItem, thenClose } from '../../components/Menu.jsx'
import { isOsFileDrag } from '../files/dragPath.js'
import { pasteFiles, type FileAttach } from './FileAttach.jsx'
import { AttachmentStrip, type DraftSecrets } from './attachments.jsx'
import { BOX_TEXT, ComposerCard, SendButton, useCaretInsert } from './ComposerCard.jsx'
import { SecretEntryRow, type SecretEntering } from './SecretEntryRow.jsx'
import { SendOrStop, type ButtonShown } from './SendOrStop.jsx'
import { fitComposerHeight } from './composerFit.js'
import { useSendKey } from './useSendKey.js'
import { composerTakes, droppedText, isTextDrag, replyTakes } from './dragLink.js'

export type InConversation = {
  sessionId: string
  inputRef: RefObject<HTMLTextAreaElement | null>
  strip: ReactNode
  notice: ReactNode
  settings: ReactNode
  onDrop: (dt: DataTransfer) => void
  onEscape: () => void
  shown: ButtonShown
}

export type ReplySecrets = DraftSecrets & { entering: SecretEntering }

export function TextComposer({
  text,
  setText,
  onSend,
  label,
  placeholder,
  sending = false,
  disabled = false,
  testId,
  sendTestId,
  files,
  secrets,
  inConversation: at,
}: {
  text: string
  setText: (next: string | ((prev: string) => string)) => void
  onSend: (words: string) => void
  label: string
  placeholder: string
  sending?: boolean
  disabled?: boolean
  testId: string
  sendTestId: string
  files?: FileAttach | undefined
  secrets?: ReplySecrets | undefined
  inConversation?: InConversation
}) {
  const sendKey = useSendKey()
  const ownRef = useRef<HTMLTextAreaElement>(null)
  const inputRef = at?.inputRef ?? ownRef
  const { insertDropped } = useCaretInsert(inputRef, setText)
  const [opened, setOpened] = useState(0)
  const openSecret = () => {
    secrets?.entering.open()
    setOpened((n) => n + 1)
  }
  const pressedIn = useRef<EventTarget | null>(null)
  const heldKeyStays = (e: KeyboardEvent) => {
    if (!e.repeat) pressedIn.current = e.target
    else if (e.target !== pressedIn.current && (e.key === 'Enter' || e.key === 'Escape')) {
      e.preventDefault()
      e.stopPropagation()
    }
  }
  const thenWrite = <A extends unknown[]>(act: (...a: A) => void) => (...a: A) => {
    act(...a)
    inputRef.current?.focus()
  }
  const words = text.trim()
  const uploading = (files?.uploading ?? 0) > 0
  const empty = !words && !files?.attachments.length && !secrets?.held.length
  const blocked = empty || sending || disabled || uploading

  useLayoutEffect(() => {
    if (inputRef.current) fitComposerHeight(inputRef.current)
  }, [text, inputRef])

  const acceptDrop = (dt: DataTransfer) => {
    const types = [...dt.types]
    if (files && isOsFileDrag(types)) return void files.take(Array.from(dt.files))
    const dropped = isTextDrag(types) && droppedText(dt.getData('text/uri-list'), dt.getData('text/plain'))
    if (dropped) insertDropped(dropped)
  }

  return (
    <form
      className={`px-conversation ${at ? 'pb-3' : 'py-3'}`}
      onKeyDownCapture={heldKeyStays}
      onSubmit={(e) => {
        e.preventDefault()
        if (!blocked) onSend(words)
      }}
    >
      <ComposerCard
        takes={(types) => (at ? composerTakes(types) : replyTakes(types, !!files))}
        onDrop={(dt, on) => {
          if (!secrets?.entering.entry || on === inputRef.current || !isTextDrag(dt.types)) (at?.onDrop ?? acceptDrop)(dt)
        }}
        onKeyDown={(e) => {
          if (!at || !isPlainEscape(e.nativeEvent)) return
          e.preventDefault()
          e.stopPropagation()
          at.onEscape()
        }}
        strip={at?.strip}
        actions={
          <>
            {at?.settings}
            {files && <AttachButton take={files.take} onSecret={secrets && openSecret} />}
            {at ? (
              <SendOrStop sessionId={at.sessionId} empty={empty && !uploading} blocked={blocked} testId={sendTestId} shown={at.shown} />
            ) : (
              <SendButton disabled={blocked} testId={sendTestId} />
            )}
          </>
        }
      >
        {files && <AttachmentStrip attachments={files.attachments} uploading={files.uploading} onRemove={thenWrite(files.remove)} secrets={secrets && { held: secrets.held, remove: thenWrite(secrets.remove) }} />}
        {secrets && <SecretEntryRow {...secrets.entering} add={thenWrite(secrets.entering.add)} close={thenWrite(() => secrets.entering.change(null))} opened={opened} />}
        {at?.notice}
        <textarea
          ref={inputRef}
          className={BOX_TEXT}
          rows={1}
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => sendKey(e) && e.currentTarget.form?.requestSubmit()}
          onPaste={(e) => files && pasteFiles(e, files.take)}
          placeholder={placeholder}
          aria-label={label}
          data-testid={testId}
          data-composer-session={at?.sessionId}
        />
      </ComposerCard>
    </form>
  )
}

export function AttachButton({ take, onSecret }: Pick<FileAttach, 'take'> & { onSecret?: (() => void) | undefined }) {
  const fileRef = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const then = thenClose(close)
  const pick = () => fileRef.current?.click()
  return (
    <>
      <input
        ref={fileRef}
        type="file"
        multiple
        className="hidden"
        data-testid="attach-input"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          void take(files)
        }}
      />
      <IconButton
        ref={trigger}
        label={onSecret ? 'Attach' : 'Attach file'}
        onClick={onSecret ? () => setOpen((v) => !v) : pick}
        {...(onSecret ? { haspopup: 'menu', expanded: open } : {})}
        testId="attach-open"
        placement="top"
        className="shrink-0"
      >
        <span className="flex size-4.5 items-center justify-center">
          <PlusIcon size={22} />
        </span>
      </IconButton>
      {onSecret && (
        <Menu open={open} onClose={close} anchor={trigger.current} trigger={trigger.current} side="above" testId="attach-menu" className="w-36">
          <MenuItem label="Attach file" onClick={then(pick)} testId="attach-file" />
          <MenuItem label="Secret" onClick={then(onSecret)} testId="attach-secret" />
        </Menu>
      )}
    </>
  )
}
