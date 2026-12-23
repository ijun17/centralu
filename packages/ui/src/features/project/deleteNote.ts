import type { ProjectInfo } from '@cc/protocol/client'

export type DeleteOutlook = 'stays' | 'may_move' | 'around_may_move' | 'unsure'

const LEFT_ALONE = 'The folder on disk is left alone.'

export const CHECKING = 'Checking what happens to the folder…'

export function awayNote(machineName: string): string {
  return `Not connected to ${machineName}, so the project only leaves the list now. The rest happens on ${machineName} when it is connected again.`
}

const COMING_BACK =
  'Nothing is deleted: put it back into the add-ons folder under its add-on id and it is that add-on again, as a new project with its ' +
  'data, logs and versions (its secrets and grants are not kept).'

const WHEN = 'when no session that could bring the project back is left in Centralu’s session archive and no other project is at the folder'

export function folderNote(project: Pick<ProjectInfo, 'fromUserFolder'>, outlook: DeleteOutlook | 'pending' | null = null): string {
  if (outlook === 'pending') return CHECKING
  const kind: DeleteOutlook = outlook ?? (project.fromUserFolder ? 'may_move' : 'stays')
  if (kind === 'stays') return LEFT_ALONE
  if (kind === 'around_may_move') {
    return (
      'This project lies inside an add-on folder from Centralu’s add-ons folder. Deleting it leaves its own folder alone, but the host may ' +
      'move the add-on folder around it to app-trash/ in the data folder of the computer it is on, when no project is left at or inside ' +
      'that folder and no session that could bring the add-on back is left in Centralu’s session archive. ' +
      COMING_BACK
    )
  }
  if (kind === 'unsure') {
    return (
      'Centralu could not check where this project’s folder is. If it is an add-on folder from Centralu’s add-ons folder, the host may move ' +
      `it to app-trash/ in the data folder of the computer it is on, ${WHEN}. ` +
      COMING_BACK
    )
  }
  return (
    'This project is an add-on folder from Centralu’s add-ons folder. The host may move the folder to app-trash/ in the data folder of the ' +
    `computer it is on, ${WHEN}. ` +
    COMING_BACK
  )
}
