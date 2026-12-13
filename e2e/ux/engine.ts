export function uxEngine(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): 'chromium' | 'webkit' {
  if (env.E2E_BROWSER === 'chromium' || env.E2E_BROWSER === 'webkit') return env.E2E_BROWSER
  return platform === 'win32' ? 'chromium' : 'webkit'
}
