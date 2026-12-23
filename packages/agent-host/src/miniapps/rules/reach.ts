type Reached = { projectId: string | null; root?: boolean }

export const mayCall = (miniapp: Reached, fromProject: string | null): boolean =>
  miniapp.root === true || (fromProject !== null && miniapp.projectId === fromProject)
