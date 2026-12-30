import { useRef } from 'react'
import { EDGE_FADE_PX, useEdgeFade } from './useEdgeFade.js'

export function BoundedText({ text, className, testId }: { text: string; className: string; testId?: string }) {
  const box = useRef<HTMLPreElement>(null)
  const fade = useEdgeFade(box, [text])
  return (
    <div className="relative">
      <pre ref={box} className={`overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] ${className}`} data-testid={testId}>
        {text}
      </pre>
      <div ref={fade.top} className="cc-edge-fade-top" style={{ height: EDGE_FADE_PX }} aria-hidden />
      <div ref={fade.bottom} className="cc-edge-fade-bottom" style={{ height: EDGE_FADE_PX }} aria-hidden />
    </div>
  )
}
