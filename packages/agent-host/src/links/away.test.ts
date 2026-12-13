import { describe, expect, it } from 'vitest'
import { isNoAnswer } from './away.js'
import { sshFailure } from './tunnel.js'

describe('a machine that does not answer', () => {
  it.each([
    'ssh could not reach laptop: ssh: connect to host laptop.example.ts.net port 22: Operation timed out',
    'ssh could not reach box: ssh: connect to host box port 22: Connection timed out',
    'ssh could not reach box: ssh: connect to host 10.0.0.7 port 22: No route to host',
    'ssh could not reach box: ssh: connect to host 10.0.0.7 port 22: Network is unreachable',
    'ssh could not reach box: ssh: connect to host box port 22: Host is down',
    'ssh could not reach box: ssh: Could not resolve hostname box: Name or service not known',
    'ssh could not reach box: ssh: Could not resolve hostname box: nodename nor servname provided, or not known',
    'ssh could not reach box: ssh: Could not resolve hostname box: Temporary failure in name resolution',
    'ssh could not reach box: ssh: Could not resolve hostname box: No such host is known.',
    'ssh could not reach box: channel 0: open failed: connect failed: No route to host',
    'ssh could not reach box: channel 0: open failed: connect failed: Connection timed out',
    'ssh could not reach box: Connection to UNKNOWN port 65535 timed out',
  ])('is away: %s', (line) => {
    expect(isNoAnswer(line)).toBe(true)
  })

  it.each([
    'ssh could not reach box: me@box: Permission denied (publickey).',
    'ssh could not reach box: Host key verification failed.',
    'ssh could not reach box: @@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@',
    'ssh could not reach box: ssh: connect to host box port 22: Connection refused',
    'ssh could not reach box: kex_exchange_identification: Connection closed by remote host',
    'ssh could not reach box: Connection reset by 10.0.0.7 port 22',
    'Centralu could not be started on Box: the launcher refused a Node below the floor',
    'Centralu is not installed on Box (run `npm i -g centralu` there, then `centralu serve` once)',
    'ssh to box did not finish within 30 seconds',
    'ssh could not reach box: Connection to 10.0.0.7 port 22 timed out',
    'ssh could not reach box: Connection timed out during banner exchange',
    'ssh could not reach box: curl: (28) Operation timed out after 30001 milliseconds with 0 out of 0 bytes received',
    'ssh could not reach box: The operation timed out because a response was not received from the virtual machine or container',
    'ssh: connect to host box port 22: Operation timed out',
    'Centralu says: connect to host box port 22: Operation timed out',
    '',
  ])('stays an error: %s', (line) => {
    expect(isNoAnswer(line)).toBe(false)
  })
})

describe('a machine behind a jump host', () => {
  const closed = 'Connection closed by UNKNOWN port 65535'
  it.each([
    `channel 0: open failed: connect failed: No route to host\r\nstdio forwarding failed\r\n${closed}\r\n`,
    `channel 0: open failed: connect failed: Network is unreachable\nstdio forwarding failed\n${closed}\n`,
    `channel 0: open failed: connect failed: Host is down\nstdio forwarding failed\n${closed}\n`,
    `channel 0: open failed: connect failed: Connection timed out\nstdio forwarding failed\n${closed}\n`,
    `ssh: connect to host jump.example port 22: No route to host\r\n${closed}\r\n`,
  ])('is away when the line before the close says nothing answered: %j', (stderr) => {
    expect(isNoAnswer(sshFailure('box', stderr))).toBe(true)
  })

  it.each([
    `me@jump.example: Permission denied (publickey).\r\n${closed}\r\n`,
    `channel 0: open failed: administratively prohibited: open failed\nstdio forwarding failed\n${closed}\n`,
    `channel 0: open failed: connect failed: Connection refused\nstdio forwarding failed\n${closed}\n`,
    `${closed}\n`,
  ])('stays an error otherwise: %j', (stderr) => {
    expect(isNoAnswer(sshFailure('box', stderr))).toBe(false)
  })
})
