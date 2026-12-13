const SSH_FAILED = /^ssh could not reach .*?: /
export const CONNECT_FAILED = 'Operation timed out|Connection timed out|No route to host|Network is unreachable|Host is down'
const NO_ANSWER = new RegExp(
  [
    `^(?:ssh: )?connect to host \\S+ port \\d+: (?:${CONNECT_FAILED})\\.?$`,
    '^(?:ssh: )?Could not resolve hostname \\S+: .+$',
    `^channel \\d+: open failed: connect failed: (?:${CONNECT_FAILED})\\.?$`,
    '^Connection to UNKNOWN port 65535 timed out$',
  ].join('|'),
  'i',
)

export function isNoAnswer(message: string): boolean {
  const failed = SSH_FAILED.exec(message)
  return failed !== null && NO_ANSWER.test(message.slice(failed[0].length).trim())
}
