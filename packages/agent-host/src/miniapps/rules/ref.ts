import { splitQualified } from '../../links/machine-ids.js'

export type MiniappRef = { projectId: string | null; appId: string }

export const onAnotherComputer = (ref: Pick<MiniappRef, 'projectId'>): boolean => ref.projectId !== null && splitQualified(ref.projectId) !== null
