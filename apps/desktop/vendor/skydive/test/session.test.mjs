// Kit: exercise the same system prompt and injected transport as the desktop host.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ComputerConversation, createComputerModel } from '../src/index.mjs'

test('long runs keep whole exchanges, original goal, corrections and recent images', async () => {
  const memory = new ComputerConversation({ fastFrames: 2, slowFrames: 2 })
  const infer = createComputerModel({
    transport: async ({ messages }) => {
      assert.equal(messages.length, 256)
      assert.equal(messages[0].role, 'system')
      assert.match(messages[1].content[0].text, /original goal.*\n.*correction/)
      for (let index = 1; index < messages.length; index += 2) {
        const request = messages[index]
        assert.equal(request.role, 'user')
        const records = request.content[0].text.split('\n').map(JSON.parse)
        const count = records.find(record => record.observation).observation.actionCount
        assert.equal(count, 13 + (index - 1) / 2)
        if (index === 255) break
        const reply = messages[index + 1]
        assert.equal(reply.role, 'assistant')
        assert.equal(JSON.parse(reply.content).step, count)
      }
      const images = messages.flatMap(({ content }) => Array.isArray(content) ? content : [])
        .filter(part => part.type === 'image_url').map(part => part.image_url.url)
      assert.deepEqual(images, [139, 140].map(i => 'data:image/jpeg;base64,' + image(i)))
      return { message: { content: '{"op":"check"}' } }
    },
  })
  const image = index => Buffer.from(String(index)).toString('base64')
  for (const role of ['fast', 'slow']) {
    const session = memory[role]
    session.record({ runStart: true, user: 'original goal' })
    for (let i = 0; i <= 140; i++) {
      if (i === 4) session.record({ user: 'correction' })
      session.observe({ data: image(i), width: 10, height: 10, actionCount: i })
      if (i === 140) break
      const action = { op: 'press', key: 'tab', step: i }
      session.reply(action)
      session.record({ action, result: 'dispatched' })
    }
    const snapshot = session.snapshot({ latestUser: 'correction' })
    await infer({ role, ...snapshot, frame: snapshot.frames.at(-1) })
    session.clear()
    assert.deepEqual(session.snapshot({}).frames, [])
    assert.doesNotMatch(JSON.stringify(session.snapshot({})), /original goal|correction/)
  }
})
