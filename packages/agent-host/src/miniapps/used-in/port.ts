import type { SettingsRecords } from '../../dev-services/store/settings.js'

export type { UsedIn } from './used-in.js'

export type MiniappIdent = { projectId: string | null; appId: string; root?: boolean }
export type UsedInChange = { miniapp: MiniappIdent; added: string[]; removed: string[] }
export type UsedInStore = Pick<SettingsRecords, 'appSetting' | 'setAppSetting' | 'deleteAppSetting' | 'settingKeys'>
