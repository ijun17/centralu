import { osPathBaseName } from '@cc/protocol/client'
import { isImageLinkPath } from './filePath.js'
import { ReplyImage } from './ReplyImage.jsx'
import { UserAttachment } from './attachments.jsx'

export function MailFiles({ files, sessionId }: { files: readonly { path: string }[]; sessionId: string | null }) {
  if (files.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1.5 pt-1">
      {files.map(({ path }) => {
        const name = osPathBaseName(path)
        return sessionId !== null && isImageLinkPath(name) ? <ReplyImage key={path} path={path} alt={name} sessionId={sessionId} /> : <UserAttachment key={path} att={{ kind: 'file', path, name }} />
      })}
    </div>
  )
}
