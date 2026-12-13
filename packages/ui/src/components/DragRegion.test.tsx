import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MockPlatform } from '@cc/platform/mock'
import { PlatformProvider } from '../app/PlatformProvider.jsx'

type Props = Record<string, unknown>
const seen = vi.hoisted(() => ({ region: null as Props | null }))

vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const real = await importOriginal<typeof import('react/jsx-dev-runtime')>()
  const jsxDEV = ((type: unknown, props: Props, ...rest: unknown[]) => {
    if (type === 'div' && props['data-testid'] === 'bar') seen.region = props
    return (real.jsxDEV as (...a: unknown[]) => unknown)(type, props, ...rest)
  }) as typeof real.jsxDEV
  return { ...real, jsxDEV }
})
const { DragRegion } = await import('./DragRegion.jsx')

const platform = new MockPlatform()
const startWindowDrag = vi.spyOn(platform.system, 'startWindowDrag').mockResolvedValue(undefined)

function press(over: { target?: Partial<HTMLElement>; detail?: number; button?: number; outside?: boolean } = {}) {
  const target = { closest: () => null, hasAttribute: () => false, getAttribute: () => null, ...over.target }
  const preventDefault = vi.fn()
  const event = {
    button: over.button ?? 0,
    detail: over.detail ?? 1,
    target,
    currentTarget: { contains: () => !over.outside },
    preventDefault,
  }
  ;(seen.region?.onMouseDown as (e: unknown) => void)(event)
  return { preventDefault }
}

beforeEach(() => {
  startWindowDrag.mockClear()
  seen.region = null
  renderToStaticMarkup(
    <PlatformProvider platform={platform}>
      <DragRegion testId="bar" />
    </PlatformProvider>,
  )
})

describe('the window drag handle', () => {
  it('starts the window drag from a press on bare header space, keeping focus where it was', () => {
    const { preventDefault } = press()
    expect(startWindowDrag).toHaveBeenCalledTimes(1)
    expect(preventDefault).toHaveBeenCalled()
  })

  it('starts no drag from a press on a popover or backdrop marked data-no-drag, whose click a Windows drag would swallow (#365)', () => {
    press({ target: { closest: (selector: string) => (selector.includes('[data-no-drag]') ? ({} as Element) : null) } })
    expect(startWindowDrag).not.toHaveBeenCalled()
  })

  it('starts no drag from a press that only reached it through a portal by the component tree (#365)', () => {
    press({ outside: true })
    expect(startWindowDrag).not.toHaveBeenCalled()
  })

  it('leaves a double click to the shell, which maximizes on the marked region itself', () => {
    press({ detail: 2 })
    expect(startWindowDrag).not.toHaveBeenCalled()
  })

  it('starts no drag from any button but the primary one', () => {
    press({ button: 2 })
    expect(startWindowDrag).not.toHaveBeenCalled()
  })
})
