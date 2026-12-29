# Programs of your own

How a program you wrote, such as a chat bot, works with the sessions of a Centralu that runs on the same computer.

## Allow it

1. In Centralu, open Settings, Machines, **Programs** and press **Allow a program…**.
2. Give it a name. Its messages stand in a conversation under that name.
3. Copy the key into the program's own settings. Centralu shows it once and keeps only its hash.

**Revoke** in the same place closes the program's connection and refuses its key from then on. What the program had
started goes on. A key stays good until then, also after `centralu serve --rotate-token`.

A program can read all your sessions and run commands on this computer and on linked ones, and so can anyone whose
messages it passes on. It cannot answer a question a session asks you, nor your mail. What cannot be undone waits for
your answer in the window, and is refused while no window is open ([security.md](security.md) §1, §3).

## Connect

1. Read `port` from the file `host.lock` in Centralu's data folder (`.centralu` in your home folder), **before every
   connection**: each start of Centralu can take another port. The file has no port while Centralu starts, and may
   name an old one after a crash.
2. Open a WebSocket to `127.0.0.1` at that port. Every frame is one JSON object.
3. Send `prove` and check the answer before you send the key: it shows that this is the Centralu that made the key.
   A wrong answer means another program has the port, or the key was revoked.
   When no answer comes within a few seconds, give up as well.
4. Send `hello` with the key. After `hello_ok` you can call methods and events arrive. Events the host still keeps come
   again: skip those whose `seq` is not above `currentSeq` of the `hello_ok`. To get only what you missed after a broken
   connection, send the last `seq` as `afterSeq` and the `streamEpoch` of the last `hello_ok`. `resyncRequired` in the
   answer means that not everything came, as after a restart: `messages.load` has it.
5. When the connection closes, or none comes about, wait a moment and start again at 1. A refused connection may give no
   `close`. Code 4001 after `hello` means the key is not accepted.

Centralu has to run: a program does not start it. On macOS, a connected program keeps it running in the background
after the window closes, when "Keep agents running after Centralu quits" is on.

## What stays

These names and the fields the example below uses stay from version to version. Everything else can change.

| Name | What it is for |
|---|---|
| `sessions.list` | The sessions, each with its `id`, `name`, `projectId` and `state` |
| `messages.load` | A conversation's messages, the way to read what was said while you were not connected |
| `agents.send` | A message to a session |
| `agents.sent` | Whether a message with an `id` arrived |
| `agents.createSession` | A new session in a project |
| `message_delta` | The next piece of a reply |
| `turn_complete` | The session finished its turn |
| `state_change` | The session works, waits for you or rests; a stopped turn ends with it |
| `error` | A turn failed, with `error.message` |

A session of a linked computer can be read, but takes no message from a program here.

To send again after a connection broke, give the message an `id`: a random UUID whose last group is `ce47a1ce47a1`.
Centralu takes each id once.

## Example

Node 22 or later, no packages. It sends each line you type to one session and prints the replies. Put the key in the
environment variable `CENTRALU_KEY` and start it with `node program.mjs "<session name>"`.

```js
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const key = process.env.CENTRALU_KEY
const lock = join(process.env.CC_DATA_DIR ?? join(homedir(), '.centralu'), 'host.lock')
const keyHash = createHash('sha256').update(key).digest('hex')
const proofFor = (nonce) => createHmac('sha256', keyHash).update(`centralu host proof v2\0${nonce}`).digest('base64url')

let sessionId
let reply = ''
let calls = 0
let seen = 0
let epoch
const offline = async () => {
  throw new Error('not connected')
}
let call = offline

function heard(event) {
  if (event.sessionId !== sessionId) return
  if (event.type === 'message_delta') reply += event.text
  if (event.type === 'error') console.error(event.error.message)
  const over = ['turn_complete', 'error'].includes(event.type) || (event.type === 'state_change' && event.state !== 'working')
  if (!over || !reply) return
  console.log(reply)
  reply = ''
}

async function connection() {
  const { port } = JSON.parse(readFileSync(lock, 'utf8'))
  const socket = new WebSocket(`ws://127.0.0.1:${port}`)
  const nonce = randomBytes(24).toString('base64url')
  const waiting = new Map()
  const send = (frame) => socket.send(JSON.stringify(frame))
  const callHere = (method, params) =>
    new Promise((resolve, reject) => {
      const id = String(++calls)
      waiting.set(id, { resolve, reject })
      send({ kind: 'rpc', id, method, params })
    })
  socket.onopen = () => send({ kind: 'prove', nonce, credential: key.split(':')[1] })
  socket.onmessage = ({ data }) => {
    const frame = JSON.parse(data)
    if (frame.kind === 'proof') {
      if (frame.mac === proofFor(nonce)) send({ kind: 'hello', token: key, protocolVersion: 2, afterSeq: seen, streamEpoch: epoch })
      else {
        console.error('Another program has the port, or the key was revoked')
        socket.close()
      }
    } else if (frame.kind === 'hello_ok') {
      clearTimeout(limit)
      if (frame.streamEpoch !== epoch) {
        seen = frame.currentSeq
        reply = ''
      }
      epoch = frame.streamEpoch
      call = callHere
      call('sessions.list', {}).then(
        (sessions) => {
          sessionId = sessions.find((s) => s.name === process.argv[2])?.id
          console.log(sessionId ? 'Connected' : `No session is named ${process.argv[2]}`)
        },
        (e) => console.error(e.message),
      )
    } else if (frame.kind === 'res') {
      const asked = waiting.get(frame.id)
      waiting.delete(frame.id)
      if (frame.ok) asked?.resolve(frame.result)
      else asked?.reject(new Error(frame.error.message))
    } else if (frame.kind === 'event' && frame.seq > seen) {
      seen = frame.seq
      heard(frame.event)
    }
  }
  let limit
  const code = await new Promise((over) => {
    limit = setTimeout(over, 5000)
    socket.onclose = ({ code }) => over(code)
  })
  clearTimeout(limit)
  socket.close()
  call = offline
  for (const { reject } of waiting.values()) reject(new Error('the connection closed'))
  return code
}

createInterface({ input: process.stdin }).on('line', (text) =>
  call('agents.send', { sessionId, text }).catch((e) => console.error(e.message)),
)

while ((await connection().catch(() => null)) !== 4001) {
  console.error('Not connected, trying again')
  await new Promise((next) => setTimeout(next, 2000))
}
console.error('The key is not accepted. Allow the program again to get a new one.')
process.exit(1)
```
