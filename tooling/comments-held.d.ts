/** The files of a swept folder that `guard/comments` does not read yet; each has a finding, so a cleared one has to leave */
export const COMMENTS_LEFT: readonly string[]
/** The files `guard/comments` holds above its own share (COMMENT_SHARE_PCT) of comment lines, each at its share now */
export const COMMENT_SHARE_HELD: { readonly files: Readonly<Record<string, number>> }
