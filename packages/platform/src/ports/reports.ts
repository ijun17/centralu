import type { ReportEntry, RpcResult } from '@cc/protocol/client'

export type ReportFrame = RpcResult<'reports.frame'>

export type NativeOutcome = { supported: boolean; reason?: string }

export interface ReportsPort {
  list(): Promise<ReportEntry[]>
  resolve(sessionId: string, path: string): Promise<ReportEntry | null>
  frame(id: string, opts: { hostOrigin: string; capture?: boolean; machine?: string | null }): Promise<ReportFrame>
  preview(id: string, machine?: string | null): Promise<string | null>
  savePreview(id: string, modifiedAt: number, png: string, machine?: string | null): Promise<boolean>
  remove(id: string): Promise<NativeOutcome>
  openInBrowser(id: string): Promise<NativeOutcome>
}
