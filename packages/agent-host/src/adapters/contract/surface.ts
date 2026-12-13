export type SurfaceKind = 'command' | 'message' | 'capability'

export const SURFACE_KINDS: readonly SurfaceKind[] = ['command', 'message', 'capability']

export type ToolSurface = {
  version: string
  offered: Partial<Record<SurfaceKind, readonly string[]>>
}

export type SurfaceBaseline = ToolSurface & {
  recorded: string
}

type SurfaceTreatment =
  | 'blocked'
  | 'dropped'
  | 'worked-around'

export type SurfaceLimitation = {
  kind: SurfaceKind
  name: string
  treatment: SurfaceTreatment
  measured: string
  offeredWhenMeasured: boolean
  followsOffer?: boolean
  note: string
}

export type SurfaceInputs = Readonly<Record<string, string>>

export type SurfaceEnv = {
  packageDir(name: string): Promise<string>
  run(command: string, args: readonly string[]): Promise<string>
  tempDir(): string
}

export type AdapterSurface = {
  gather(env: SurfaceEnv): Promise<SurfaceInputs>
  read(inputs: SurfaceInputs): ToolSurface
  readonly limitations: readonly SurfaceLimitation[]
  readonly baseline: SurfaceBaseline
}
