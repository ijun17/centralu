import type { Attachment } from '@cc/protocol'
import { realOs } from '../../os/real.js'
import { withAttachmentPaths } from '../contract.js'
import { readImageFile } from '../images.js'

export type PromptBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

const looksLikeImage = (a: Attachment): boolean => a.kind === 'image' || a.mime?.startsWith('image/') === true

async function imageBlock(a: Attachment, cwd: string): Promise<PromptBlock | null> {
  const { path } = realOs().paths
  const read = await readImageFile(path.isAbsolute(a.path) ? a.path : path.join(cwd, a.path))
  return 'note' in read ? null : { type: 'image', data: read.data, mimeType: read.mime }
}

export async function promptContent(text: string, attachments: readonly Attachment[], at: { cwd: string; images: boolean }): Promise<PromptBlock[]> {
  const blocks = await Promise.all(attachments.map(async (a) => (at.images && looksLikeImage(a) ? imageBlock(a, at.cwd) : null)))
  const named = attachments.filter((_, i) => !blocks[i])
  return [{ type: 'text', text: withAttachmentPaths(text, named) }, ...blocks.filter((b) => b !== null)]
}
