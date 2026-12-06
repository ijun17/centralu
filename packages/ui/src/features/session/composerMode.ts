/**
 * The box under a pane's conversation. `session`: the session's composer, its draft sent as a turn. `reply`: a mail's reply box
 * (`ReplyBox`), its draft the mail's (`replyDrafts`), sending the words as the mail's reply (on mail with choices, picking none,
 * `replyMode`); `send` says whether the host took it, and a refused reply stays in the box.
 */
export type ComposerMode = { kind: 'session' } | { kind: 'reply'; mailId: string; send: (text: string) => Promise<boolean> }

export const COMPOSER_KINDS: readonly ComposerMode['kind'][] = ['session', 'reply']
