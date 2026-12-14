import { APP_VERSION } from './version.generated.js'

export const APP_NAME = 'Centralu'

export const APP_ID = 'app.centralu'

export { APP_VERSION }

export const APP_SLUG = 'centralu'

export const CLIENT_INFO = { name: APP_SLUG, title: APP_NAME, version: APP_VERSION } as const

export const DATA_DIR = '.centralu'

export const USER_DIR = APP_NAME

export const PROJECTS_DIR = 'projects'

export const DATA_DIR_DEV = '.centralu-dev'

export const DATA_DIR_LEGACY = { prod: '.control-center', dev: '.control-center-dev' } as const
export const LEGACY_GRID_TABLE = 'control_center'
