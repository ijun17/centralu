export function e2eEngine(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): 'chromium' | 'webkit' | undefined {
  if (env.E2E_BROWSER === 'chromium' || env.E2E_BROWSER === 'webkit') return env.E2E_BROWSER
  return platform === 'win32' ? 'chromium' : undefined
}

export function e2eReplayPart(env: NodeJS.ProcessEnv = process.env): 'only' | 'skip' | undefined {
  const part = env.E2E_REPLAY
  if (part === undefined || part === '') return undefined
  if (part === 'only' || part === 'skip') return part
  throw new Error(`E2E_REPLAY is "${part}": it names "only" (the replay project alone) or "skip" (all the others)`)
}
