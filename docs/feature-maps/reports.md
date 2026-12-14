# Reports

An HTML file an agent wrote for the person, in `~/Centralu/reports`, listed in the Report view under Grid and shown
isolated, full size, as a card, or as a card under the reply that links it (#2919). Rules: [security-boundaries/reports.md](../security-boundaries/reports.md),
[rpc/reports.md](../rpc/reports.md), [domain-model.md](../domain-model.md) §1 "Report".

| Part | Where |
|---|---|
| Screen | `packages/ui/src/features/reports/ReportView.tsx` (`ReportView`, `withLeaving`); `packages/ui/src/features/reports/ReportCard.tsx`; `packages/ui/src/features/reports/ReportFull.tsx`; `packages/ui/src/features/reports/ReportMenu.tsx`; `packages/ui/src/features/reports/DeleteReportDialog.tsx`; `packages/ui/src/features/reports/PreviewCapture.tsx`; `packages/ui/src/features/reports/ReplyReports.tsx` (`ReplyReports`, `resolveLinks`); `packages/ui/src/features/session/chat-stream/answerBubble.ts` (`answerTexts`); `packages/ui/src/features/reports/previews.ts` (`ReportPreviews`, `reportPostOf`); `packages/ui/src/features/sidebar/ReportButton.tsx`; `packages/ui/src/store/navigation.ts` (`reportActions`); `packages/ui/src/store/state/reports.ts`; `packages/platform/src/ports/reports.ts` (`ReportsPort`) |
| Host | `packages/agent-host/src/apps/reports/reports.ts` (`Reports`); `packages/agent-host/src/apps/reports/report-files.ts`; `packages/agent-host/src/apps/reports/report-previews.ts`; `packages/agent-host/src/apps/reports/report-scripts.ts` (`captureOnly`); `packages/agent-host/src/apps/reports/wire-reports.ts`; `packages/agent-host/src/apps/rpc.ts`; `apps/desktop/src-tauri/src/os_integration.rs` (`open_report`) |
| Protocol | `packages/protocol/src/entities/reports.ts` (`ReportEntry`, `isReportName`, `REPORT_POST`, `writtenReports`); `packages/protocol/src/commands/methods/reports.ts`; `packages/protocol/src/events.ts` (`reports_changed`) |
| Store | `packages/agent-host/src/dev-services/store/messages.ts` (`ReportLinkRecords`, table `report_links`); `<data>/report-previews` |
| Documents | `docs/security-boundaries/reports.md`; `docs/rpc/reports.md`; `docs/stored-shapes.md`; `docs/spikes/2026-12-report-previews.md` |
| Tests | `packages/agent-host/src/apps/reports/reports.test.ts`; `packages/ui/src/store/store-reports.test.ts`; `packages/ui/src/features/reports/previews.test.ts`; `packages/ui/src/features/reports/ReplyReports.test.ts`; `e2e/reports.spec.ts`; `e2e/reply-reports.spec.ts`; `e2e/ux/reports.task.ts` |
