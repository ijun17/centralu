type Reached = { projectId: string | null; root?: boolean }

export const mayCall = (addon: Reached, fromProject: string | null): boolean =>
  addon.root === true || (fromProject !== null && addon.projectId === fromProject)
