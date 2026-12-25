import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isPlainEscape } from '../../app/keys.js'
import { IconButton } from '../../components/IconButton.jsx'
import { PlusIcon } from '../../components/icons.jsx'
import { Menu, MenuItem, thenClose } from '../../components/Menu.jsx'
import { isOsFileDrag } from '../files/dragPath.js'
import { pasteFiles, type FileAttach } from './FileAttach.jsx'
import { AttachmentStrip } from './attachments.jsx'
import { BOX_TEXT, ComposerCard, SendButton, useCaretInsert } from './ComposerCard.jsx'
import { fitComposerHeight } from './composerFit.js'
import { droppedText, isTextDrag, replyTakes } from './dragLink.js'
import { useSecretRow, type ReplySecrets } from './useSecretRow.jsx'
import { useSendKey } from './useSendKey.js'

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
  strip,
  onEscape,
  pressed = 0,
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
  strip?: ReactNode
  onEscape?: (() => void) | undefined
  pressed?: number
}) {
  const sendKey = useSendKey()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { insertDropped } = useCaretInsert(inputRef, setText)
  const secret = useSecretRow(inputRef, secrets)
  const words = text.trim()
  const uploading = (files?.uploading ?? 0) > 0
  const blocked = (!words && !files?.attachments.length && !secrets?.held.length) || sending || disabled || uploading

  useLayoutEffect(() => {
    if (inputRef.current) fitComposerHeight(inputRef.current)
  }, [text, inputRef])
  useEffect(() => {
    if (pressed > 0) inputRef.current?.focus()
  }, [pressed])

  const acceptDrop = (dt: DataTransfer) => {
    const types = [...dt.types]
    if (files && isOsFileDrag(types)) return void files.take(Array.from(dt.files))
    const dropped = isTextDrag(types) && droppedText(dt.getData('text/uri-list'), dt.getData('text/plain'))
    if (dropped) insertDropped(dropped)
  }

  return (
    <form
      className="px-conversation py-3"
      {...secret.heldKeyStays}
      onSubmit={(e) => {
        e.preventDefault()
        if (!blocked) onSend(words)
      }}
    >
      <ComposerCard
        takes={(types) => replyTakes(types, !!files)}
        onDrop={(dt, on) => {
          if (secret.takesDrop(dt, on)) acceptDrop(dt)
        }}
        onKeyDown={(e) => {
          if (!onEscape || !isPlainEscape(e.nativeEvent)) return
          e.preventDefault()
          e.stopPropagation()
          onEscape()
        }}
        strip={strip}
        actions={
          <>
            {files && <AttachButton take={files.take} onSecret={secret.open} />}
            <SendButton disabled={blocked} testId={sendTestId} />
          </>
        }
      >
        {files && <AttachmentStrip attachments={files.attachments} uploading={files.uploading} onRemove={secret.thenWrite(files.remove)} secrets={secret.marks} />}
        {secret.row}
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
