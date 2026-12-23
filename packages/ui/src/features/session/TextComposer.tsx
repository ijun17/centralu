import { useLayoutEffect, useRef } from 'react'
import { IconButton } from '../../components/IconButton.jsx'
import { PlusIcon } from '../../components/icons.jsx'
import { isOsFileDrag } from '../files/dragPath.js'
import { pasteFiles, type FileAttach } from './FileAttach.jsx'
import { AttachmentStrip } from './attachments.jsx'
import { BOX_TEXT, ComposerCard, SendButton, useCaretInsert } from './ComposerCard.jsx'
import { fitComposerHeight } from './composerFit.js'
import { useSendKey } from './useSendKey.js'
import { droppedText, isTextDrag, replyTakes } from './dragLink.js'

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
  framed = true,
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
  framed?: boolean
}) {
  const sendKey = useSendKey()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { insertDropped } = useCaretInsert(inputRef, setText)
  const words = text.trim()
  const blocked = (!words && !files?.attachments.length) || sending || disabled || (files?.uploading ?? 0) > 0

  useLayoutEffect(() => {
    if (inputRef.current) fitComposerHeight(inputRef.current)
  }, [text])

  const acceptDrop = (dt: DataTransfer) => {
    const types = [...dt.types]
    if (files && isOsFileDrag(types)) return void files.take(Array.from(dt.files))
    const dropped = isTextDrag(types) && droppedText(dt.getData('text/uri-list'), dt.getData('text/plain'))
    if (dropped) insertDropped(dropped)
  }

  return (
    <form
      className={framed ? 'border-t border-line-chrome px-conversation py-3' : undefined}
      onSubmit={(e) => {
        e.preventDefault()
        if (!blocked) onSend(words)
      }}
    >
      {files && <AttachmentStrip attachments={files.attachments} uploading={files.uploading} onRemove={files.remove} />}
      <ComposerCard takes={(types) => replyTakes(types, !!files)} onDrop={acceptDrop}>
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
        {files && <AttachButton take={files.take} />}
        <SendButton disabled={blocked} testId={sendTestId} />
      </ComposerCard>
    </form>
  )
}

export function AttachButton({ take }: Pick<FileAttach, 'take'>) {
  const fileRef = useRef<HTMLInputElement>(null)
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
      <IconButton label="Attach file" onClick={() => fileRef.current?.click()} testId="attach-open" placement="top" className="shrink-0">
        <PlusIcon size={15} />
      </IconButton>
    </>
  )
}
