import { expect, it } from 'vitest'
import { firstSentence } from './firstSentence.js'

it.each([
  ['The draft is ready. Read it today.', 'The draft is ready.'],
  ['# Build #12\n\nThe draft is ready.', 'Build #12'],
  ['\n\n**Done**: all pass! More below.', 'Done: all pass!'],
  ['Use e.g. port 8080 on v1.2.3 first. Then stop.', 'Use e.g. port 8080 on v1.2.3 first.'],
  ['He said "stop." Then left.', 'He said "stop."'],
  ['끝났습니다. 확인해 주세요.', '끝났습니다.'],
  ['完成了。请看。', '完成了。'],
  ['No end to this line', 'No end to this line'],
  ['', ''],
])('a folded mail says its first sentence, without Markdown marks: %j', (body, first) => {
  expect(firstSentence(body)).toBe(first)
})
