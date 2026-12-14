# Report previews: a live frame or a captured image (#2919, 2026-12-15)

A report card shows a 16:10 picture of the report. Two ways were weighed: a live frame per card, scaled down, or an image
the report draws of itself once. The memory budget of #2792 (400 MB settled, measured 540 MB with six panels in
[ux-metrics.md](../ux-metrics.md) "Memory budget") made many live frames a real risk, so both were measured first.

## What was run

One script on a branch not merged (`report-preview-spike`, `e2e/report-preview-spike.mts`, run under the e2e lock). The
parent page is on `http://localhost:<a>`; each report is the real `proxyPageHtml` in opaque mode with the real
`buildViewCsp` header on `http://127.0.0.1:<b>`, so the frame is isolated as a report is. The sample report has stat cards,
inline SVG, a canvas chart its script draws, a `data:` image and a table.

1. **Capture.** In its `sandbox="allow-scripts"` frame, after load, fonts and two frames, the report draws itself into a
   canvas through an SVG `foreignObject` (its canvases first copied as images, the page's background filled) and posts a
   640×400 PNG to the parent.
2. **Freeze.** A frame busy for 4 s; the parent's longest gap between animation frames.
3. **Memory.** A grid of 12 cards, four to a row: live frames scaled from 1280×800 (`sandbox=""`, no script) against 12
   `<img>` of the captured PNG, after 6 s, as the engine's content and GPU footprints (and macOS `footprint`'s graphics
   regions).

## Results

| | WebKit 26.5, macOS | Chromium 151, macOS | Chromium 151, Windows 11 |
|---|---|---|---|
| Capture | works, 21 ms, 28 KB; matches the frame's own screenshot, the script-drawn chart included | works, 11 ms, 30 KB | works, 21 ms, 26 KB |
| Parent's longest frame gap, 4 s busy frame | 4,009 ms | 3,992 ms | 3,983 ms |
| 12 live frames over the empty page | +42 MB content, +107 MB GPU (+104 MB graphics regions) | +48 MB content, +7 MB GPU | +42 MB content, +0.4 MB GPU |
| 12 images over the empty page | +2 MB content, +1 MB GPU | +7 MB content, +4 MB GPU | +5 MB content, +0.4 MB GPU |

The macOS runs were made by the orchestrating session's host machine between two #2894 runs; the Windows run here.
Playwright's Chromium runs without site isolation (one renderer held both pages), so its freeze says nothing of WebView2,
which isolates a cross-site frame by default; WebKit's is Playwright's build, not the app's WKWebView.

## Decided

- **Previews are captured images (B)**, made once per report and time, with a plain poster (the title) until one exists.
  On WebKit a live grid cost about 150 MB for 12 cards; the images cost about 3 MB. The capture as measured here ran the
  report's scripts and kept a script-drawn chart; as built, it runs none of them (owner, #2919: card previews run no
  script), so such a chart is blank in the preview as in a live preview without script, and shows once the report is opened.
- **No live frame stays mounted for a card**, and the full view drops its frame when the person leaves it.
- The freeze is the limit written in [security-boundaries/reports.md](../security-boundaries/reports.md): scripts stay on
  in the full view (owner, 2026-12-15).
