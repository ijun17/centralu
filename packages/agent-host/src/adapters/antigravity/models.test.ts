import { afterEach, describe, expect, it } from 'vitest'
import { fakeInstall, fakeSignIn, HOST_TEST_ARCHIVE, pathIn, tempData, write } from './agent-files.test-helpers.js'
import { AgySetup } from './setup.js'
import { AGY_BASELINE_MODELS, listAgyModels, saveAgyModels } from './models.js'

const data: { done(): void }[] = []
afterEach(() => {
  for (const d of data.splice(0)) d.done()
})

describe('listAgyModels and saveAgyModels', () => {
  it('throws toolNotInstalled when archive is null or tool is not installed', async () => {
    const t = tempData()
    data.push(t)
    const setup = new AgySetup({ home: t.home, archive: null, version: '1.4.3', appFound: () => false })
    const signedOut = () => new Error('signed out')
    await expect(listAgyModels(t.home, null, setup, signedOut, 'Antigravity', 'install')).rejects.toThrow('Antigravity is not installed')
  })

  it('throws signedOut when setup is not ready', async () => {
    const t = tempData()
    data.push(t)
    fakeInstall(t.home, HOST_TEST_ARCHIVE)
    const setup = new AgySetup({ home: t.home, archive: HOST_TEST_ARCHIVE, version: '1.4.3', appFound: () => false })
    const signedOut = () => new Error('Antigravity is not signed in')
    await expect(listAgyModels(t.home, HOST_TEST_ARCHIVE, setup, signedOut, 'Antigravity')).rejects.toThrow('Antigravity is not signed in')
  })

  it('returns baseline models when no models.json cache exists', async () => {
    const t = tempData()
    data.push(t)
    fakeInstall(t.home, HOST_TEST_ARCHIVE)
    fakeSignIn(t.home)
    const setup = new AgySetup({ home: t.home, archive: HOST_TEST_ARCHIVE, version: '1.4.3', appFound: () => false })
    const signedOut = () => new Error('signed out')
    const models = await listAgyModels(t.home, HOST_TEST_ARCHIVE, setup, signedOut, 'Antigravity')
    expect(models).toEqual(AGY_BASELINE_MODELS)
  })

  it('returns cached models from models.json when available', async () => {
    const t = tempData()
    data.push(t)
    fakeInstall(t.home, HOST_TEST_ARCHIVE)
    fakeSignIn(t.home)
    const setup = new AgySetup({ home: t.home, archive: HOST_TEST_ARCHIVE, version: '1.4.3', appFound: () => false })
    const customModels = [
      {
        id: 'custom-argon',
        label: 'Custom Argon',
        efforts: ['low', 'high'],
        defaultEffort: 'high',
        tiers: [],
      },
    ]
    await saveAgyModels(t.home, customModels)
    const signedOut = () => new Error('signed out')
    const models = await listAgyModels(t.home, HOST_TEST_ARCHIVE, setup, signedOut, 'Antigravity')
    expect(models).toEqual(customModels)
  })

  it('falls back to baseline models when models.json is corrupted', async () => {
    const t = tempData()
    data.push(t)
    fakeInstall(t.home, HOST_TEST_ARCHIVE)
    fakeSignIn(t.home)
    const setup = new AgySetup({ home: t.home, archive: HOST_TEST_ARCHIVE, version: '1.4.3', appFound: () => false })
    write(pathIn(t.home.root, 'models.json'), 'invalid-json')
    const signedOut = () => new Error('signed out')
    const models = await listAgyModels(t.home, HOST_TEST_ARCHIVE, setup, signedOut, 'Antigravity')
    expect(models).toEqual(AGY_BASELINE_MODELS)
  })
})
