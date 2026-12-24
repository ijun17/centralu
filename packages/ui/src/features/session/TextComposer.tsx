import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { isPlainEscape } from '../../app/keys.js'
import { IconButton } from '../../components/IconButton.jsx'
import { PlusIcon } from '../../components/icons.jsx'
import { isOsFileDrag } from '../files/dragPath.js'
import { pasteFiles, type FileAttach } from './FileAttach.jsx'
import { AttachmentStrip } from './attachments.jsx'
import { BOX_TEXT, ComposerCard, SendButton, useCaretInsert } from './ComposerCard.jsx'
import { SendOrStop, type ButtonShown } from './SendOrStop.jsx'
import { fitComposerHeight } from './composerFit.js'
import { useSendKey } from './useSendKey.js'
import { composerTakes, droppedText, isTextDrag, replyTakes } from './dragLink.js'

export type InConversation = {
  sessionId: string
  inputRef: RefObject<HTMLTextAreaElement | null>
  framed: boolean
  strip: ReactNode
  notice: ReactNode
  footer: ReactNode
  onDrop: (dt: DataTransfer) => void
  onEscape: () => void
  shown: ButtonShown
}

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
  inConversation?: InConversation
}) {
  const sendKey = useSendKey()
  const ownRef = useRef<HTMLTextAreaElement>(null)
  const inputRef = at?.inputRef ?? ownRef
  const { insertDropped } = useCaretInsert(inputRef, setText)
  const words = text.trim()
  const uploading = (files?.uploading ?? 0) > 0
  const empty = !words && !files?.attachments.length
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
      className={`px-conversation py-3 ${at?.framed === false ? '' : 'border-t border-line-chrome'}`}
      onSubmit={(e) => {
        e.preventDefault()
        if (!blocked) onSend(words)
      }}
    >
      {files && <AttachmentStrip attachments={files.attachments} uploading={files.uploading} onRemove={files.remove} />}
      {at?.notice}
      <ComposerCard
        takes={(types) => (at ? composerTakes(types) : replyTakes(types, !!files))}
        onDrop={at?.onDrop ?? acceptDrop}
        onKeyDown={(e) => {
          if (!at || !isPlainEscape(e.nativeEvent)) return
          e.preventDefault()
          e.stopPropagation()
          at.onEscape()
        }}
        strip={at?.strip}
      >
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
        {files && <AttachButton take={files.take} />}
        {at ? (
          <SendOrStop sessionId={at.sessionId} empty={empty && !uploading} blocked={blocked} testId={sendTestId} shown={at.shown} />
        ) : (
          <SendButton disabled={blocked} testId={sendTestId} />
        )}
      </ComposerCard>
      {at?.footer}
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
