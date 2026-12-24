function bytesInline(img: HTMLImageElement): string {
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  canvas.getContext('2d')?.drawImage(img, 0, 0)
  return canvas.toDataURL('image/png')
}

export function inlineSelectedImages(): void {
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed) return
  for (const img of document.images) {
    const url = img.src
    if (!url.startsWith('blob:') || img.naturalWidth === 0 || !selection.containsNode(img, true)) continue
    try {
      img.src = bytesInline(img)
      setTimeout(() => (img.src = url))
    } catch {
      continue
    }
  }
}
