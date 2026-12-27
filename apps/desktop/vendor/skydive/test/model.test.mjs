import assert from 'node:assert/strict'
import test from 'node:test'
import { createComputerModel } from '../src/model.mjs'

test('Kit advertises only supported desktop actions and handles unexpected annotations without dispatch', async () => {
  for (const op of ['draw_screen', 'annotate_screen', 'explain_screen', 'clear_annotations']) {
    const model = createComputerModel({ transport: async ({ messages }) => {
      assert.doesNotMatch(messages[0].content, /draw_screen|annotate_screen|explain_screen|clear_annotations|rendered receipt/)
      return { message: { content: JSON.stringify({ op }) } }
    } })
    const input = { frame: { width: 100, height: 100 }, messages: [] }
    assert.deepEqual(await model({ ...input, role: 'fast' }), { op: 'check' })
    const result = await model({ ...input, role: 'slow' })
    assert.equal(result.op, 'report')
    assert.equal(result.outcome, 'blocked')
  }
})

// Kit transport converts before the desktop adapter applies display scale and offset.
test('Kit normalizes both drag endpoints against a rectangular capture and rejects out-of-bounds actions', async () => {
  let action = { op: 'drag', x: 500, y: 555, to_x: 999, to_y: 0 }
  const model = createComputerModel({ transport: async ({ messages }) => {
    assert.match(messages[0].content, /normalized pointer/)
    return { message: { content: JSON.stringify(action) } }
  } })
  const request = { role: 'fast', frame: { width: 1152, height: 787 }, messages: [] }
  assert.deepEqual(await model(request), { op: 'drag', x: 576, y: 436, to_x: 1150, to_y: 0 })
  action = { op: 'scroll', dx: 0, dy: -200 }
  assert.deepEqual(await model(request), action)
  action = { op: 'click', x: 1000, y: 500 }
  await assert.rejects(model(request), /Invalid normalized coordinate/)
})

function infer(content, { role = 'fast', finish = 'stop', onRequest = () => {} } = {}) {
  const model = createComputerModel({
    base: 'https://example.test/v1', key: 'test',
    request: async (_, init) => {
      onRequest(JSON.parse(init.body))
      return Response.json({ choices: [{ finish_reason: finish, message: { content } }] })
    },
  })
  return model({ role, messages: [], signal: new AbortController().signal })
}

test('fast model receives a JSON keyboard example with an array of keys', async () => {
  const hotkey = { op: 'hotkey', keys: ['cmd', 'space'] }
  let prompt
  const decision = await infer(JSON.stringify(hotkey), {
    onRequest: body => { prompt = body.messages[0].content },
  })
  assert.ok(prompt.includes(JSON.stringify(hotkey)))
  assert.deepEqual(decision, hotkey)
})

test('one standalone or fenced decision survives format labels and nested data', async () => {
  const overlay = { op: 'explain_screen', boxes: [{ x: 5, y: 7, x2: 40, y2: 20, text: 'save {"foo": 1}' }] }
  const json = JSON.stringify(overlay, null, 2)
  for (const content of [
    json,
    '  ```JSON\n' + json + '\n``` ',
    '操作如下：' + json,
    'Action:\n```json\n' + json + '\n```',
  ]) assert.deepEqual(await infer(content), overlay)
  const report = { op: 'report', outcome: 'completed', text: 'Done.' }
  assert.deepEqual(await infer('Result:\n' + JSON.stringify(report), { role: 'slow' }), report)
})

test('ambiguous or malformed decisions fail once without exposing the response', async () => {
  const action = '{"op":"text","text":"private data"}'
  await assert.rejects(infer(action, { finish: 'length' }), /Invalid computer_use decision/)
  for (const content of [
    'null', 'Do not run:\n' + action, action + '\nThis was only an example.',
    'no decision', '{}', '{"op":1}', '{"op":"click",}', action + '\n' + action,
    '```json\n' + action + '\n```\n```json\n' + action + '\n```',
    '[' + action + ']', JSON.stringify(action), '```json\n' + action,
    action + '\n```', 'Do not run ' + action, '{"example":' + action + '}',
  ]) {
    let requests = 0
    await assert.rejects(infer(content, { onRequest: () => { requests++ } }), {
      message: 'Invalid computer_use decision',
    })
    assert.equal(requests, 1)
  }
})
