import { useState, type ChangeEvent, type SelectHTMLAttributes } from 'react'
import { isPlainEnter } from '../../app/keys.js'
import { ChevronIcon } from '../../components/icons.jsx'
import { TextInput, type TextInputProps } from '../../components/TextField.jsx'

const SELECT_TONE = {
  compact: 'bg-surface-floor',
  raised: 'bg-surface-raised',
} as const

export function SettingsSelect({
  tone,
  className,
  ...props
}: { tone: keyof typeof SELECT_TONE } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`relative inline-flex min-w-0 ${className ?? ''}`.trim()}>
      <select
        {...props}
        className={`w-full min-w-0 cursor-pointer appearance-none truncate rounded-md border border-line py-1 pl-2 pr-6 text-sm text-ink transition-colors hover:border-line-strong focus:border-line-strong focus:outline-none disabled:cursor-default disabled:opacity-50 ${SELECT_TONE[tone]}`}
      />
      <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-faint">
        <ChevronIcon open size={11} />
      </span>
    </span>
  )
}

const OTHER = '\u0000other'

export function OtherOption() {
  return <option value={OTHER}>Other…</option>
}

export function useOtherChoice(initial: { other: boolean; draft: string }) {
  const [other, setOther] = useState(initial.other)
  const [draft, setDraft] = useState(initial.draft)
  const [asked, setAsked] = useState(false)
  return {
    other,
    draft,
    setDraft,
    asked,
    shown: (value: string) => (other ? OTHER : value),
    onSelect: (e: ChangeEvent<HTMLSelectElement>, seed: string, pick: (value: string) => void) => {
      if (e.target.value === OTHER) {
        setOther(true)
        setAsked(true)
        setDraft(seed)
        return
      }
      setOther(false)
      pick(e.target.value)
    },
    close: () => setOther(false),
  }
}

export function OtherInput({
  draft,
  onDraft,
  commit,
  ...props
}: {
  draft: string
  onDraft: (draft: string) => void
  commit: () => void
} & Omit<TextInputProps, 'value' | 'onChange' | 'onBlur' | 'onKeyDown' | 'type'>) {
  return (
    <TextInput
      {...props}
      value={draft}
      spellCheck={false}
      maxLength={200}
      onChange={(e) => onDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (isPlainEnter(e.nativeEvent)) commit()
      }}
    />
  )
}
