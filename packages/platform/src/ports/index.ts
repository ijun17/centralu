import type { AppViewsPort } from './app-views.js'
import type { DesktopFilesPort } from './desktop-files.js'
import type { EventsPort } from './events.js'
import type { HostCalls } from './host-calls.js'
import type { BackgroundPort, RelaunchPort } from './lifecycle.js'
import type { PlatformCapabilities, SystemPort } from './system.js'

export * from './app-views.js'
export * from './common.js'
export * from './desktop-files.js'
export * from './events.js'
export * from './host-calls.js'
export * from './lifecycle.js'
export * from './system.js'
export * from './workspace.js'

export interface Platform extends HostCalls {
  system: SystemPort
  events: EventsPort
  appViews: AppViewsPort
  desktopFiles: DesktopFilesPort
  background?: BackgroundPort
  relaunch?: RelaunchPort
  capabilities: PlatformCapabilities
  dispose(): Promise<void>
}
