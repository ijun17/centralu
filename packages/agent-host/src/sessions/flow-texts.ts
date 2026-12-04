// The sessions module's flows' refusals and notices an agent reads, as facts the MCP module words (design §10, `FLOW_TEXTS`)

/** A project of a lookup's answer, with the machine it is on (null: this computer) and why that machine cannot be asked */
export type ProjectChoice = { name: string; id: string; machine: string | null; away?: string }

/** Why add_project stops before the card: where, and what is there */
export type FolderRefused = { where: string; why: 'missing' | 'file' } | { where: string; why: 'project'; project: { name: string; id: string } }

export type FlowTexts = {
  noMachineLinked: string
  noMachineNamed(named: string): string
  ownSettings: string
  noSuchSession(id: string): string
  appMadeHere: string
  noProjectGiven: string
  noProjectNamed(ref: string, like: readonly string[]): string
  projectsMissing(ref: string, missing: readonly { machine: string; why: string }[]): string
  projectMachineDown(ref: string, machine: string, why: string): string
  projectAmbiguous(choices: readonly ProjectChoice[]): string
  projectAway(one: ProjectChoice & { machine: string; away: string }): string
  folderRefused(fact: FolderRefused): string
  folderChanged(fact: FolderRefused): string
  /** The person's answer to add_project's or create_project's card: denied, or withdrawn (null) */
  projectCard(decision: 'deny' | null, nothing: 'added' | 'made'): string
  cloning(git: string, where: string): string
}
