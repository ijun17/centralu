import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NOTIFY_POLICY } from '@cc/core'
import { DEFAULT_UI_PREFERENCES, notifyPolicyOf } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { useStore } from './store.js'
import { resetStore } from './store.test-helpers.js'

const tick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => resetStore())

describe('the notification switches live in the host (#1306)', () => {
  it("take the host's record over the workspace snapshot's copy", async () => {
    const mock = new MockPlatform()
    mock.uiPrefs = { ...DEFAULT_UI_PREFERENCES, notifyPolicy: { ...DEFAULT_NOTIFY_POLICY, sound: false } }
    mock.workspaceSnapshot = { notifyPolicy: { ...DEFAULT_NOTIFY_POLICY, sound: true, approval: false } } as never
    await useStore.getState().attach(mock)
    await tick()
    expect(notifyPolicyOf(useStore.getState().prefs)).toEqual({ ...DEFAULT_NOTIFY_POLICY, sound: false })
  })

  it("take the snapshot's copy from a host that answers without them, as before", async () => {
    const mock = new MockPlatform()
    mock.workspaceSnapshot = { notifyPolicy: { ...DEFAULT_NOTIFY_POLICY, done: false } } as never
    vi.spyOn(mock.prefs, 'get').mockResolvedValue({ ...DEFAULT_UI_PREFERENCES })
    const save = vi.spyOn(mock.prefs, 'set').mockResolvedValue({ ...DEFAULT_UI_PREFERENCES })
    await useStore.getState().attach(mock)
    await tick()
    expect(notifyPolicyOf(useStore.getState().prefs)).toEqual({ ...DEFAULT_NOTIFY_POLICY, done: false })
    useStore.getState().setNotifyPolicy({ ...notifyPolicyOf(useStore.getState().prefs), sound: false })
    await tick()
    expect(save).toHaveBeenCalledWith({ patch: { notifyPolicy: { sound: false } } })
    await useStore.getState().refreshPrefs()
    expect(notifyPolicyOf(useStore.getState().prefs)).toEqual({ ...DEFAULT_NOTIFY_POLICY, done: false, sound: false })
  })

  it('save only the switches that changed, so another writer\'s change to a different one is not undone', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    await tick()
    const save = vi.spyOn(mock.prefs, 'set')
    useStore.getState().setNotifyPolicy({ ...notifyPolicyOf(useStore.getState().prefs), sound: false })
    await tick()
    expect(save).toHaveBeenCalledWith({ patch: { notifyPolicy: { sound: false } } })
    expect((mock.workspaceSnapshot as { notifyPolicy?: unknown } | null)?.notifyPolicy).toBeUndefined()
    await mock.prefs.set({ patch: { notifyPolicy: { error: false } } })
    await tick()
    useStore.getState().setNotifyPolicy({ ...notifyPolicyOf(useStore.getState().prefs), allDone: false })
    await tick()
    expect(mock.uiPrefs.notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, sound: false, error: false, allDone: false })
    save.mockClear()
    useStore.getState().setNotifyPolicy({ ...notifyPolicyOf(useStore.getState().prefs) })
    await tick()
    expect(save).not.toHaveBeenCalled()
  })

  it('follow a change another writer made, on prefs_changed', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    await tick()
    await mock.prefs.set({ patch: { notifyPolicy: { whenFocused: true, approval: false } } })
    await tick()
    await tick()
    expect(notifyPolicyOf(useStore.getState().prefs)).toEqual({ ...DEFAULT_NOTIFY_POLICY, whenFocused: true, approval: false })
    expect(useStore.getState().prefs.notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, whenFocused: true, approval: false })
  })

  it('also follow another setting the Assistant changed (the theme), without a reload', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    await tick()
    await mock.prefs.set({ patch: { textSize: 1.25 } })
    await tick()
    await tick()
    expect(useStore.getState().prefs.textSize).toBe(1.25)
  })

  it('do not take an older reading over this window\'s own change that is still on its way', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    await tick()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const realSave = mock.prefs.set
    vi.spyOn(mock.prefs, 'set').mockImplementation(async ({ patch }) => {
      await gate
      return realSave({ patch })
    })
    useStore.getState().setNotifyPolicy({ ...DEFAULT_NOTIFY_POLICY, sound: false })
    const load = vi.spyOn(mock.prefs, 'get')
    await useStore.getState().refreshPrefs()
    expect(load).not.toHaveBeenCalled()
    expect(notifyPolicyOf(useStore.getState().prefs).sound).toBe(false)
    release()
    await tick()
    await tick()
    expect(load).toHaveBeenCalledTimes(1)
    expect(notifyPolicyOf(useStore.getState().prefs).sound).toBe(false)
    expect(useStore.getState().prefs.notifyPolicy?.sound).toBe(false)
  })

  it('do not unfold a group folded meanwhile when the reading of an earlier fold arrives (#666)', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    await tick()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const realSave = mock.prefs.set
    vi.spyOn(mock.prefs, 'set').mockImplementation(async ({ patch }) => {
      await gate
      return realSave({ patch })
    })
    const saving = useStore.getState().setPrefs({ foldedGroups: ['session:a'] })
    const savingTwo = useStore.getState().setPrefs({ foldedGroups: ['session:a', 'session:b'] })
    await useStore.getState().refreshPrefs()
    expect(useStore.getState().prefs.foldedGroups).toEqual(['session:a', 'session:b'])
    release()
    await Promise.all([saving, savingTwo])
    await tick()
    expect(useStore.getState().prefs.foldedGroups).toEqual(['session:a', 'session:b'])
  })
})
