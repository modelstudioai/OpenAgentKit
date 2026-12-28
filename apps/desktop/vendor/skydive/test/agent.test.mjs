import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SkydiveAgent, ComputerConversation, DesktopConversationStore, createComputerModel, validateAction,
} from '../src/index.mjs'
import { createInput } from '../src/input.mjs'

const completed = { op: 'report', outcome: 'completed', text: 'verified' }
const click = { op: 'click', x: 3, y: 6 }
// The privacy sentinel must not be a possible substring of a random session UUID.
const frame = { width: 10, height: 10, data: 'c2t5ZGl2ZQ==' }

function setup(t, predict) {
  // Scripted foreground tests have a silent, independent observer.
  return withMonitor(t, input => input.periodic ? { op: 'progress' } : predict(input))
}

function withMonitor(t, infer) {
  const calls = [], deliveries = [], errors = []
  const host = {
    async call(action) {
      calls.push(action.op)
      if (action.op === 'frame') return { ...frame, time: calls.length }
    },
    close() {},
  }
  const c = new SkydiveAgent({ host, infer, publish: v => deliveries.push(v), onError: e => errors.push(e) })
  t.after(() => c.close())
  return { c, calls, deliveries, errors }
}

test('only slow reports to the frontend after a fresh observation and can replan', async t => {
  const roles = [], times = []
  const decisions = [click, { op: 'check' }, { op: 'plan', text: 'try again' },
    { op: 'check' }, completed]
  const { c, calls, deliveries, errors } = setup(t, async input => {
    roles.push(input.role)
    times.push(input.frame.time)
    return decisions.shift()
  })
  await c.submit('open')
  assert.deepEqual(roles, ['fast', 'fast', 'slow', 'fast', 'slow'])
  assert.ok(times.every((x, i) => !i || x > times[i - 1]))
  assert.deepEqual(deliveries.map(d => d.phase), ['observing', 'running', 'checking', 'running', 'checking', 'reported'])
  assert.equal(deliveries.at(-1).text, 'verified')
  assert.ok(deliveries.every(d => !d.mode))
  assert.equal(calls.at(-1), 'stop')
  assert.deepEqual(errors, [])
})

for (const pendingRole of ['fast', 'slow']) {
  test('latest instruction preempts a non-cooperative ' + pendingRole + ' prediction', { timeout: 1500 }, async t => {
    const started = Promise.withResolvers(), release = Promise.withResolvers()
    const inputs = []
    const { c, calls, errors, deliveries } = setup(t, async input => {
      inputs.push(input)
      if (input.revision === 0) {
        if (input.role !== pendingRole) return { op: 'check' }
        started.resolve(input)
        return release.promise
      }
      assert.equal(input.history.at(-1).user, 'latest')
      if (input.role === 'slow') return completed
      return input.steps.length ? { op: 'check' } : { op: 'scroll', dy: 3 }
    })
    const pending = c.submit('original')
    const old = await started.promise
    assert.equal(old.signal.aborted, false)
    c.submit('new', { turnId: '3' })
    assert.equal(c.steer('latest', { turnId: '3' }), true)
    assert.equal(c.steer('latest', { turnId: '3' }), false)
    assert.equal(old.signal.aborted, true)
    await pending
    release.resolve(pendingRole === 'fast' ? click : { ...completed, text: 'stale' })
    await new Promise(resolve => setImmediate(resolve))
    const next = inputs.find(i => i.revision)
    assert.equal(next.role, 'fast')
    assert.equal(next.revision, 2)
    assert.ok(next.frame.time > old.frame.time)
    assert.deepEqual(calls.filter(op => ['start', 'click', 'scroll', 'stop'].includes(op)), ['start', 'scroll', 'stop'])
    assert.deepEqual(deliveries.filter(d => d.phase === 'reported').map(d => d.task), ['latest'])
    assert.deepEqual(errors, [])
  })
}

test('a user correction cuts short a long wait and clears the old plan', { timeout: 1500 }, async t => {
  const waiting = Promise.withResolvers()
  const { c, errors } = setup(t, async ({ role, revision, condition, steps }) => {
    if (revision) {
      assert.equal(condition, null)
      assert.ok(!steps.some(s => s.op === 'plan'))
      return role === 'slow' ? completed : { op: 'check' }
    }
    if (role === 'slow') return { op: 'plan', condition: 'old', text: 'wait' }
    if (!steps.length) return { op: 'check' }
    waiting.resolve()
    return { op: 'wait', ms: 5000 }
  })
  const pending = c.submit('old')
  await waiting.promise
  await new Promise(resolve => setImmediate(resolve))
  c.submit('new', { turnId: '2' })
  await pending
  assert.deepEqual(errors, [])
})

test('an already dispatched action finishes once before changing course', async t => {
  const sent = Promise.withResolvers(), finish = Promise.withResolvers()
  const { c, calls, errors } = setup(t, async ({ revision, role, steps }) => {
    if (!revision) return click
    assert.equal(steps[0].op, 'click')
    return role === 'slow' ? completed : { op: 'check' }
  })
  const call = c.host.call
  c.host.call = async action => {
    if (action.op === 'click') {
      sent.resolve()
      await finish.promise
    }
    return call(action)
  }
  const pending = c.submit('original')
  await sent.promise
  c.submit('change', { turnId: '2' })
  finish.resolve()
  await pending
  assert.equal(calls.filter(op => op === 'click').length, 1)
  assert.deepEqual(errors, [])
})

test('only a nonempty instruction can start work, and idle steer is ignored', async t => {
  const { c, calls } = setup(t, () => ({ op: 'idle' }))
  assert.equal(c.submit({ content: 'not text' }), undefined)
  assert.equal(c.submit('   '), undefined)
  assert.equal(c.steer('correction'), false)
  assert.deepEqual(calls, [])
  await c.submit('first instruction')
  assert.equal(c.running, false)
  assert.equal(c.steer('too late'), false)
  assert.deepEqual(c.history.map(item => item.user), ['first instruction'])
})

test('a fast report or a slow action fails closed', async t => {
  for (const path of [[{ op: 'report', text: 'fake' }], [{ op: 'ask' }, click]]) {
    const { c, calls, errors, deliveries } = setup(t, async () => path.shift())
    await c.submit('select')
    assert.equal(errors.length, 1)
    assert.ok(!deliveries.some(d => d.phase === 'reported'))
    assert.ok(!calls.includes('click'))
    assert.equal(calls.at(-1), 'stop')
  }
})

test('reject unknown tools and out-of-bounds coordinates', () => {
  for (const action of [{ op: 'shell' }, { ...click, x: -1 }, { ...click, y: 10 }]) {
    assert.throws(() => validateAction(action, frame))
  }
})

test('model requests route by role and use independent thinking settings', async () => {
  const requests = []
  const call = createComputerModel({ base: 'https://example.test/v1', key: 'test',
    fastModel: 'fast-m', slowModel: 'slow-m',
    request: async (url, init) => {
      requests.push(JSON.parse(init.body))
      return Response.json({ choices: [{ message: { content: '{"op":"check"}' } }] })
    },
  })
  for (const role of ['fast', 'slow']) await call({ role, frame, signal: new AbortController().signal })
  assert.deepEqual(requests.map(r => [r.model, r.enable_thinking]), [['fast-m', false], ['slow-m', true]])
})

test('late revisions of completed turns cannot renew control', async t => {
  const { c, calls } = setup(t, async () => ({ op: 'idle' }))
  await c.submit('first', { turnId: '1' })
  await c.submit('second', { turnId: '2' })
  await c.submit('first revision', { turnId: '1' })
  await c.submit('second', { turnId: '2' })
  assert.equal(calls.filter(x => x === 'start').length, 2)
})

test('cancel abandons pending work and allows a fresh command', { timeout: 1500 }, async t => {
  const started = Promise.withResolvers()
  const { c, calls, errors } = setup(t, async ({ history }) => {
    if (history.at(-1).user === 'cancel this') {
      started.resolve()
      return new Promise(() => {})
    }
    return { op: 'idle' }
  })
  c.submit('cancel this')
  await started.promise
  assert.equal(c.running, true)
  await c.cancel()
  assert.equal(c.running, false)
  assert.deepEqual(calls, ['start', 'frame', 'release_inputs', 'stop'])
  await c.submit('new instruction')
  assert.equal(calls.filter(op => op === 'start').length, 2)
  await c.close()
  assert.equal(c.submit('closed'), undefined)
  assert.deepEqual(errors, [])
})

test('long runs retain full text and bounded images and log safe timings', async t => {
  let actions = 0
  const logs = []
  const { c, errors } = setup(t, async ({ role, periodic, steps, messages, frames, onMetrics }) => {
    assert.ok(frames.length <= (role === 'fast' ? 5 : 10))
    if (actions === 40 && role === 'fast') {
      assert.equal(steps.length, 40)
      assert.equal(messages.filter(m => m.role === 'assistant').length, 40)
      assert.match(JSON.stringify(messages), /private input/)
    }
    onMetrics({ outputTokens: 9 })
    if (role === 'slow') {
      assert.equal(actions % 5, 0)
      return periodic ? { op: 'progress', summary: 'private result' } : completed
    }
    if (actions === 40) return { op: 'check' }
    actions++
    return actions === 1 ? { op: 'text', text: 'private input' } : { op: 'press', key: 'right' }
  })
  c.logger = { info: (event, fields) => logs.push({ event, ...fields }) }
  await c.submit('private speech')
  assert.deepEqual(errors, [])
  const rounds = logs.filter(l => l.event === 'computer_use.inference')
  const moves = logs.filter(l => l.event === 'computer_use.action')
  assert.equal(rounds.filter(l => !l.periodic).length, 42)
  assert.equal(moves.length, 40)
  assert.equal(moves.at(-1).key, 'right')
  assert.ok(rounds.every(l => l.inferenceMs >= 0 && (l.periodic || l.outputTokens === 9)))
  assert.ok(moves.every(l => l.actionMs >= 0 && l.status === 'ok'))
  assert.ok(logs.every(l => l.runId === logs[0].runId && l.elapsedMs >= 0))
  assert.equal(logs.at(-1).reason, 'completed')
  assert.equal(logs.at(-1).actionCount, 40)
  assert.doesNotMatch(JSON.stringify(logs), /private/)
  assert.ok(!JSON.stringify(logs).includes(frame.data))
})

test('failed requests and interrupted inferences record distinct exit reasons', async t => {
  const logs = []
  const { c } = setup(t, async () => { throw Error('computer_use HTTP 429') })
  c.logger = { info: (event, fields) => logs.push({ event, ...fields }) }
  await c.submit('one')
  assert.equal(logs.at(-1).reason, 'http_429')
  const started = Promise.withResolvers()
  c.infer = ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason))
    started.resolve()
  })
  c.submit('two', { turnId: '2' })
  await started.promise
  await c.close('emergency_stop')
  assert.equal(logs.at(-2).status, 'aborted')
  assert.equal(logs.at(-1).reason, 'emergency_stop')
})

test('repetition is dispatched unchanged and the slow decision ends work directly', async t => {
  const path = [click, click, click, click, click, { op: 'check' }, completed]
  const { c, calls, errors, deliveries } = setup(t, async () => path.shift())
  await c.submit('increase the value five times')
  assert.equal(calls.filter(op => op === 'click').length, 5)
  assert.deepEqual(errors, [])
  assert.equal(deliveries.at(-1).reason, 'completed')
})

test('idle during work delegates to the slow model and progress preserves the goal', async t => {
  const path = [click, { op: 'idle' }, { op: 'progress', condition: 'all items processed', text: 'one left' },
    { op: 'scroll', dy: 1 }, { op: 'check' }, completed]
  const inputs = []
  const { c, calls, deliveries, errors } = setup(t, async ({ role, condition }) => {
    inputs.push({ role, condition })
    return path.shift()
  })
  await c.submit('process the whole list')
  assert.deepEqual(errors, [])
  assert.ok(calls.includes('scroll'))
  assert.equal(inputs[2].role, 'slow')
  assert.equal(inputs.at(-1).condition, 'all items processed')
  assert.equal(deliveries.at(-1).phase, 'reported')
  assert.equal(deliveries.at(-1).lastFastDecision, 'check')
})

test('a request for user input pauses immediately without extra decisions', async t => {
  const path = [{ op: 'ask' }, { op: 'report', outcome: 'needs_input', text: 'Which item?' }]
  const { c, deliveries, errors } = setup(t, async () => path.shift())
  await c.submit('select an item')
  assert.deepEqual(errors, [])
  assert.equal(deliveries.at(-1).phase, 'paused')
  assert.equal(deliveries.at(-1).reason, 'needs_input')
})

test('a pending monitor does not stall actions or replace the fast prediction on progress', { timeout: 1500 }, async t => {
  const monitor = Promise.withResolvers()
  let actions = 0, samples = 0
  const { c, calls, deliveries, errors } = withMonitor(t, async ({ periodic, role, signal }) => {
    if (periodic) {
      samples++
      if (samples > 1) return new Promise(() => {})
      return monitor.promise
    }
    if (role === 'slow') return completed
    if (actions === 10) {
      monitor.resolve({ op: 'progress', summary: 'ten processed' })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(signal.aborted, false)
      return { op: 'check' }
    }
    actions++
    return click
  })
  await c.submit('process items')
  assert.deepEqual(errors, [])
  assert.equal(samples, 2)
  assert.equal(calls.filter(op => op === 'click').length, 10)
  assert.ok(deliveries.some(d => d.summary === 'ten processed'))
})

test('a review of the empty field cannot request duplicate typing after dispatch', { timeout: 1500 }, async t => {
  const pending = Promise.withResolvers()
  let monitor, fast = 0
  const { c, calls, errors, deliveries } = withMonitor(t, async ({ periodic, role, signal }) => {
    if (periodic) {
      if (monitor) return { op: 'progress' }
      monitor = signal
      return pending.promise
    }
    if (role === 'slow') return completed
    if (++fast === 2) {
      assert.equal(monitor.aborted, false)
      pending.resolve({ op: 'plan', text: 'empty, type again' })
      await new Promise(resolve => setImmediate(resolve))
    }
    return fast > 2 ? { op: 'check' } : { op: 'text', text: 'weather report' }
  })
  await c.submit('draft once')
  assert.deepEqual(errors, [])
  assert.equal(calls.filter(op => op === 'text').length, 1)
  assert.equal(deliveries.at(-1).phase, 'reported')
})

test('a review from before a submit chord cannot replace the current plan', { timeout: 1500 }, async t => {
  const pending = Promise.withResolvers()
  const { c, errors, calls } = withMonitor(t, async ({ periodic, role, signal, steps }) => {
    if (periodic) return steps.length ? { op: 'progress' } : pending.promise
    if (role === 'slow') return completed
    if (!steps.length) return { op: 'hotkey', keys: 'command + return' }
    pending.resolve({ op: 'plan', text: 'send again' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(signal.aborted, false)
    assert.deepEqual(steps.map(step => step.op), ['hotkey'])
    return { op: 'check' }
  })
  await c.submit('send once')
  assert.deepEqual(errors, [])
  assert.equal(calls.filter(op => op === 'hotkey').length, 1)
})

test('an unchanged screen does not dispatch a second Enter after a send', async t => {
  const enter = { op: 'press', key: 'enter' }
  const actions = [enter, {op:'wait', ms:0}, enter, completed]
  const { c, calls, errors } = setup(t, async () => actions.shift())
  await c.submit('send once')
  assert.deepEqual(errors, [])
  assert.equal(calls.filter(op => op === 'press').length, 1)
})

test('a new field can receive the same value', async t => {
  const text = { op: 'text', text: 'same' }
  const actions = [text, click, text, { op: 'check' }, completed]
  const { c, calls, errors } = setup(t, async () => actions.shift())
  await c.submit('fill both fields')
  assert.deepEqual(errors, [])
  assert.equal(calls.filter(op => op === 'text').length, 2)
})

test('two Enter presses for different apps are distinct, refocusing the same editor cannot duplicate text', async t => {
  const enter = {op:'press',key:'enter'}
  const text = {op:'text',text:'weather report'}
  const actions = [enter, enter, text, click, text, completed]
  const { c, calls, errors } = setup(t, async () => actions.shift())
  const original = c.host.call
  c.host.call = async action => {
    const result = await original(action)
    if (action.op === 'frame') result.keyboardTarget = calls.includes('press') ? 'editor' : 'launcher'
    return result
  }
  await c.submit('open an editor then send')
  assert.deepEqual(errors, [])
  assert.equal(calls.filter(op => op === 'press').length, 2)
  assert.equal(calls.filter(op => op === 'text').length, 1)
})

// Recreate the agent and native input instance on each handover, as the Mac
// host does. Continue after a verifier check to exercise both duplicate guards.
function keyboardTask(t) {
  const conversation = new ComputerConversation()
  const down = [], calls = [], checks = [], posted = [], states = []
  let attempt = 0
  async function run(script, { field = 'a', goal = 'send', beforeKey, afterAction } = {}) {
    const errors = [], logs = [], requests = []
    let focus
    const input = createInput((op, key, mask, x, y, chunk) => {
      if (op === 0) return true
      if (op === 6) {
        beforeKey?.(agent, key)
        down.push(key)
        posted.push(chunk ?? key)
      }
    })
    const agent = new SkydiveAgent({
      conversation,
      publish: state => states.push(state),
      onError: error => errors.push(error),
      logger: { info: (...args) => logs.push(args) },
      infer: async request => {
        requests.push(request)
        if (request.periodic) return { op: 'progress' }
        if (request.role === 'fast') return script.shift() ?? { op: 'check' }
        checks.push(request.memory.actionCount)
        return script.length ? { op: 'plan', text: 'continue' } : completed
      },
      host: { async call(action, signal, decision) {
        if (action.op === 'frame') {
          focus = { id: 'local-focus-' + field }
          return { ...frame, keyboardTarget: focus }
        }
        if (action.op === 'release_inputs') return input.release()
        if (['start', 'stop'].includes(action.op)) return
        assert.equal(decision.keyboardTarget, focus)
        calls.push(action.op)
        await input.execute(action, { width: 10, height: 10, w: 10, h: 10 }, () => !signal.aborted)
        await afterAction?.(agent, action)
      } },
    })
    t.after(() => agent.close())
    await agent.submit(goal, { turnId: String(++attempt) })
    assert.deepEqual(errors, [])
    assert.doesNotMatch(JSON.stringify([requests, logs, conversation]), /local-focus-/)
  }
  return { run, down, checks, calls, conversation, posted, states }
}

const draft = { op: 'text', text: 'hello' }
const submit = { op: 'press', key: 'enter' }
const pauseAfterSend = (agent, action) => { if (action.op === 'press') agent.cancel('paused') }

test('equivalent Enter keys and chords share a receipt across scroll, selection and navigation', async t => {
  const { run, down, calls, checks } = keyboardTask(t)
  await run([draft, { op: 'hotkey', keys: ['meta', ' Enter ', 'return'] },
    { op: 'scroll', dy: -1 }, click, { op: 'press', key: 'ArrowRight' }, { op: 'hotkey', keys: 'Command+C' },
    draft, { op: 'press', key: ' Return ' }, { op: 'hotkey', keys: ['enter'] },
    { op: 'hotkey', keys: 'control+ RETURN ' }, { op: 'hotkey', keys: ['cmd', 'enter'] }])
  assert.deepEqual(calls, ['text', 'hotkey', 'scroll', 'click', 'press', 'hotkey'])
  assert.deepEqual(down, [0, 55, 36, 124, 55, 8])
  assert.deepEqual(checks, [6, 6, 6, 6, 6])
})

test('a completed edit allows a new submission in the same field', async t => {
  const { run, down } = keyboardTask(t)
  await run([draft, submit, { op: 'text', text: 'another' }, submit,
    { op: 'press', key: 'backspace' }, draft, submit, { op: 'hotkey', keys: ['cmd', 'v'] }, submit])
  assert.deepEqual(down, [0, 36, 0, 36, 51, 0, 36, 55, 9, 36])
})

test('resume skips the typed draft but permits the first Enter and skips subsequent sends', async t => {
  const { run, down, checks } = keyboardTask(t)
  await run([draft], { afterAction(agent) { agent.cancel('paused') } })
  await run([draft, submit], { afterAction: pauseAfterSend })
  await run([draft, submit])
  assert.deepEqual(down, [0, 36])
  assert.deepEqual(checks, [0, 0, 0])
})

const typeText = text => ({ op: 'text', text })
const pressKey = key => ({ op: 'press', key })

test('全选或双击替换后，连续执行和接管交还都不能重发替换段', async t => {
  for (const selection of [{ op: 'hotkey', keys: 'command+a' }, { ...click, count: 2 }]) {
    for (const pause of [true, false]) {
      const { run, checks, posted } = keyboardTask(t)
      const first = [typeText('draft'), selection, typeText('final'), submit]
      const retry = [typeText('final'), submit]
      if (pause) {
        await run(first, { afterAction: pauseAfterSend })
        await run(retry)
      } else await run([...first, ...retry])
      assert.deepEqual(posted.filter(value => typeof value === 'string' || value === 36), ['draft', 'final', 36])
      assert.deepEqual(checks, pause ? [0, 0] : [4, 4])
    }
  }
})

test('替换的新内容可以发送，选词范围不明确时不把替换段当成完整消息', async t => {
  const { run, posted, states } = keyboardTask(t)
  await run([draft, { op: 'hotkey', keys: ['meta', 'a'] }, typeText('final'), submit,
    typeText('other'), submit, typeText('new draft'), { ...click, count: 2 }, typeText('result'), submit,
    typeText('new result'), submit])
  assert.deepEqual(posted, ['hello', 55, 0, 'final', 36, 'other', 36, 'new draft', 'result', 36, 'new result'])
  assert.equal(states.at(-1).reason, 'needs_input')
})

test('全选后用方向键或单击取消选区，不能把再次输入原文视为替换', async t => {
  for (const move of [pressKey('ArrowRight'), click]) {
    const { run, posted } = keyboardTask(t)
    await run([draft, { op: 'hotkey', keys: 'cmd+a' }, move, draft, submit])
    assert.deepEqual(posted, ['hello', 55, 0, ...(move === click ? [] : [124]), 36])
  }
})

test('交还后重输未提交草稿的前缀、改用单键或扩大原前缀时，在写入前核对', async t => {
  const he = typeText('he')
  for (const [first, retry] of [[draft, he], [draft, pressKey('h')], [he, draft]]) {
    const { run, posted, states } = keyboardTask(t)
    await run([first], { afterAction: agent => { agent.cancel('paused') } })
    await run([retry, typeText('llo'), submit])
    assert.deepEqual(posted, [first.text])
    assert.equal(states.at(-1).reason, 'needs_input')
  }
  const continued = keyboardTask(t)
  await continued.run([he], { afterAction: agent => { agent.cancel('paused') } })
  await continued.run([typeText('llo'), submit])
  assert.deepEqual(continued.posted, ['he', 'llo', 36])
})

test('重试重复提交并核验后，不追加第二份分段草稿，普通退格也保留提交记录', async t => {
  const split = [typeText('he'), typeText('llo'), submit]
  const { run, posted, states } = keyboardTask(t)
  await run([draft, submit, ...split, ...split])
  assert.deepEqual(posted, ['hello', 36, 'he', 'llo'])
  assert.equal(states.at(-1).reason, 'needs_input')
  const edited = keyboardTask(t)
  await edited.run([draft, submit, typeText('he'), typeText('llox'), pressKey('backspace'), submit])
  assert.deepEqual(edited.posted, ['hello', 36, 'he', 'llox', 51])
})

test('输入中断后拒绝换段、单键和直接提交，不能接受虚假的完成报告；明确调整后可以重新输入', async t => {
  for (const retry of [[typeText('12345678901234'), typeText('AB'), submit], [pressKey('0'), submit], [submit]]) {
    const { run, posted, states } = keyboardTask(t)
    await run([typeText('12345678901234AB')], { beforeKey(agent) {
      if (!posted.length) return
      agent.cancel('paused')
      throw Error('focus changed')
    } })
    await run(retry)
    assert.deepEqual(posted, ['12345678901234'])
    assert.equal(states.at(-1).reason, 'needs_input')
    await run([typeText('AB'), submit], { goal: '补上 AB 再提交' })
    assert.deepEqual(posted, ['12345678901234', 'AB', 36])
  }
})

test('文本与单键混输允许重复数字、字母和同前缀的新草稿', async t => {
  const { run, posted, checks } = keyboardTask(t)
  await run([typeText('1'), pressKey('0'), typeText('0'), submit,
    typeText('1'), typeText('0'), typeText('1'), submit,
    pressKey('l'), typeText('l'), typeText('l'), submit])
  assert.deepEqual(posted, ['1', 29, '0', 36, '1', '0', '1', 36, 37, 'l', 'l', 36])
  assert.deepEqual(checks, [12])
})

test('新消息首段与已提交全文完全相同，不能跳过首段后只发后半句', async t => {
  const { run, posted, states } = keyboardTask(t)
  await run([draft, submit, draft, typeText(' world'), submit])
  assert.deepEqual(posted, ['hello', 36])
  assert.equal(states.at(-1).reason, 'needs_input')
})

test('快速交还时旧文本动作仍在执行，交给用户核对，不接受提前完成', async t => {
  const { run, posted, states } = keyboardTask(t)
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  const first = run([draft], { afterAction(agent) {
    agent.cancel('paused')
    started.resolve()
    return release.promise
  } })
  await started.promise
  try {
    await run([typeText('he'), typeText('llo'), submit])
    assert.deepEqual(posted, ['hello'])
    assert.equal(states.at(-1).reason, 'needs_input')
  } finally {
    release.resolve()
    await first
  }
})

test('同一控件提交后重新拆分或合并文本，交还时不能重复提交', async t => {
  const split = keyboardTask(t)
  await split.run([draft, submit], { afterAction: pauseAfterSend })
  await split.run([typeText('he'), typeText('llo'), { op: 'hotkey', keys: 'command+return' }])
  assert.deepEqual(split.down, [0, 36, 0, 0])
  assert.deepEqual(split.checks, [2])
  const joined = keyboardTask(t)
  await joined.run([typeText('he'), typeText('llo'), submit], { afterAction: pauseAfterSend })
  await joined.run([draft, submit])
  assert.deepEqual(joined.down, [0, 0, 36])
  assert.deepEqual(joined.checks, [0, 0])
})

test('等价 Unicode 和刚提交后的删除键不能触发重发', async t => {
  const { run, down } = keyboardTask(t)
  await run([typeText('café'), submit, typeText('cafe\u0301'), submit,
    pressKey('backspace'), typeText('café'), submit])
  assert.deepEqual(down, [0, 36, 51])
})

test('同一消息换成按键输入时拦截提交，允许连续相同的字符和前缀相同的新消息', async t => {
  const { run, down } = keyboardTask(t)
  await run([draft, submit, typeText('he'), pressKey('l'), pressKey('l'), pressKey('o'), submit,
    typeText('!'), submit, typeText('he'), typeText('lp'), submit])
  assert.deepEqual(down, [0, 36, 0, 37, 37, 31, 0, 36, 0, 0, 36])
})

test('a paused send is not replayed before the first host promise settles', { timeout: 1500 }, async t => {
  const { run, down, checks } = keyboardTask(t)
  const sent = Promise.withResolvers(), release = Promise.withResolvers()
  const first = run([draft, submit], { afterAction(agent, action) {
    if (action.op !== 'press') return
    void agent.close()
    sent.resolve()
    return release.promise
  } })
  await sent.promise
  try {
    await run([draft, submit])
    assert.deepEqual(down, [0, 36])
    assert.deepEqual(checks, [0, 0])
  } finally {
    release.resolve()
    await first
  }
  // A finished task does not block a new instruction with the same wording.
  await run([draft, submit])
  assert.deepEqual(down, [0, 36, 0, 36])
})

test('focus changes, explicit corrections and live steering allow the same text again', async t => {
  const { run, down, conversation } = keyboardTask(t)
  await run([draft, submit], { afterAction: pauseAfterSend })
  await run([draft, submit], { field: 'b', afterAction: pauseAfterSend })
  conversation.resetInput()
  await run([draft, submit], { field: 'b', afterAction: pauseAfterSend })
  let revised = false
  await run([draft, submit, draft, submit], { field: 'b', goal: 'repeat it', afterAction(agent, action) {
    if (!revised && action.op === 'press') revised = agent.steer('repeat it', { turnId: 'correction' })
  } })
  assert.deepEqual(down, [0, 36, 0, 36, 0, 36, 0, 36, 0, 36])
})

test('resume can retry a rejected key but cannot resend or submit a partially typed draft', async t => {
  const { run, down } = keyboardTask(t)
  const reject = agent => {
    agent.cancel('paused')
    throw Error('focus changed')
  }
  await run([draft, submit], { beforeKey(agent, key) { if (key === 36) reject(agent) } })
  await run([draft, submit])
  assert.deepEqual(down, [0, 36])
  const long = { op: 'text', text: 'a draft longer than one chunk' }
  await run([long], { beforeKey(agent) { if (down.length === 3) reject(agent) } })
  await run([long, submit])
  assert.deepEqual(down, [0, 36, 0])
})

test('monitor correction preempts a pending fast action without executing it', { timeout: 1500 }, async t => {
  const monitor = Promise.withResolvers()
  let count = 0
  const { c, calls, errors } = withMonitor(t, async ({ periodic, role, steps }) => {
    if (periodic) return monitor.promise
    if (role === 'slow') return completed
    if (++count <= 5) return click
    if (count === 6) {
      monitor.resolve({ op: 'plan', text: 'check the result' })
      return new Promise(() => {})
    }
    assert.equal(steps.at(-1).op, 'plan')
    return { op: 'check' }
  })
  await c.submit('process items')
  assert.deepEqual(errors, [])
  assert.equal(calls.filter(op => op === 'click').length, 5)
})

test('a terminal monitor report from before the last action requires fresh verification', { timeout: 1500 }, async t => {
  const firstFrame = Promise.withResolvers()
  const { c, calls, errors, deliveries } = withMonitor(t, async ({ periodic, role, memory, frames }) => {
    if (periodic) return firstFrame.promise
    if (!memory.actionCount) return click
    if (role === 'fast') {
      firstFrame.resolve({ ...completed, text: 'stale' })
      return new Promise(() => {})
    }
    assert.equal(frames.at(-1).actionCount, 1)
    return completed
  })
  await c.submit('click once')
  assert.deepEqual(errors, [])
  assert.equal(calls.filter(op => op === 'click').length, 1)
  assert.deepEqual(deliveries.filter(d => d.phase === 'reported').map(d => d.text), ['verified'])
  assert.equal(deliveries.at(-1).lastFastDecision, 'click')
})

test('a late monitor cannot stop a newer user instruction', { timeout: 1500 }, async t => {
  const stale = Promise.withResolvers()
  let count = 0, monitorSignal
  const { c, errors, deliveries } = withMonitor(t, async ({ periodic, role, revision, signal }) => {
    if (periodic) {
      if (!revision) monitorSignal = signal
      return stale.promise
    }
    if (revision) {
      stale.resolve({ op: 'report', text: 'old result' })
      return role === 'slow' ? completed : { op: 'check' }
    }
    if (++count <= 5) return click
    queueMicrotask(() => c.submit('new instruction', { turnId: '2' }))
    return new Promise(() => {})
  })
  await c.submit('old')
  assert.equal(monitorSignal.aborted, true)
  assert.deepEqual(errors, [])
  assert.deepEqual(deliveries.filter(d => d.phase === 'reported').map(d => d.task), ['new instruction'])
})

test('busy observer skips backlog, retains the larger slow window and carries progress to fast memory', { timeout: 1500 }, async t => {
  const release = Promise.withResolvers()
  const samples = [], fast = []
  const { c, errors } = withMonitor(t, async ({ frames, memory, role, periodic }) => {
    const ids = frames.map(f => f.actionCount)
    if (periodic) {
      samples.push(ids)
      if (samples.length === 1) return release.promise
      return new Promise(() => {})
    }
    if (role === 'slow') return completed
    fast.push(ids)
    assert.equal(memory.originalGoal, 'process list')
    if (memory.actionCount === 8) {
      release.resolve({ op: 'progress', summary: 'observed changes' })
      await new Promise(resolve => setImmediate(resolve))
    }
    if (memory.actionCount === 9) {
      assert.equal(memory.progress, 'observed changes')
      return { op: 'check' }
    }
    return click
  })
  await c.submit('process list')
  assert.deepEqual(errors, [])
  assert.deepEqual(samples, [[0], [0, 1, 2, 3, 4, 5, 6, 7, 8]])
  assert.deepEqual(fast.at(-1), [5, 6, 7, 8, 9])
})

test('model receives ordered images, cursor feedback and task memory', async () => {
  let body
  const infer = createComputerModel({ base: 'https://example.test/v1', key: 'test',
    request: async (_, init) => {
      body = JSON.parse(init.body)
      return Response.json({ choices: [{ message: { content: '{"op":"check"}' } }] })
    },
  })
  const frames = ['old', 'new'].map((data, i) => ({ ...frame, data, actionCount: i, x: i, y: 3 }))
  await infer({ role: 'fast', frame: frames[1], frames, memory: { originalGoal: 'goal' }, signal: new AbortController().signal })
  const [context, ...images] = body.messages[1].content
  const meta = JSON.parse(context.text)
  assert.equal(meta.memory.originalGoal, 'goal')
  assert.deepEqual(meta.observations.map(o => o.cursorX), [0, 1])
  assert.deepEqual(images.map(i => i.image_url.url.split(',')[1]), ['old', 'new'])
})

test('wire requests preserve each brain’s own replies and drop only the oldest image', async t => {
  const bodies = []
  let fastCalls = 0
  const model = createComputerModel({
    base: 'https://example.test/v1', key: 'test', fastModel: 'fast', slowModel: 'slow',
    request: async (_, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      const decision = body.model === 'fast'
        ? (++fastCalls <= 6 ? click : { op: 'check' })
        : body.messages[0].content.includes('observing concurrently')
          ? { op: 'progress', summary: 'public update', privateNote: 'slow only' } : completed
      return Response.json({ choices: [{ message: { content: JSON.stringify(decision) } }] })
    },
  })
  const { c, errors } = withMonitor(t, model)
  let index = 0
  c.host.call = async ({ op }) => op === 'frame' ? { ...frame, data: 'image' + ++index, time: index } : undefined
  await c.submit('first goal')
  assert.deepEqual(errors, [])
  for (const role of ['fast', 'slow']) {
    const body = bodies.filter(b => b.model === role).at(-1)
    const images = body.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
      .filter(part => part.type === 'image_url').map(part => part.image_url.url.split(',')[1])
    assert.deepEqual(images, role === 'fast' ? ['image3','image4','image5','image6','image7']
      : ['image1','image2','image3','image4','image5','image6','image7','image8'])
    const transcript = JSON.stringify(body.messages)
    assert.match(transcript, /first goal/)
    assert.match(transcript, /observation.*time\\":1/)
    const replies = body.messages.filter(m => m.role === 'assistant').map(m => JSON.parse(m.content))
    assert.ok(replies.length > 0)
    assert.ok(replies.every(r => r.op === (role === 'fast' ? 'click' : 'progress')))
    if (role === 'fast') assert.doesNotMatch(transcript, /slow only/)
  }
  const before = bodies.length
  await c.submit('second goal', { turnId: '2' })
  for (const role of ['fast', 'slow']) {
    const body = bodies.slice(before).find(b => b.model === role)
    assert.match(JSON.stringify(body.messages), /first goal.*runEnd.*second goal/)
    const images = body.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
      .filter(part => part.type === 'image_url')
    assert.equal(images.length, role === 'fast' ? 5 : 9)
  }
})

test('overlay operations dispatch without pointer input and include receipts in both sessions', async t => {
  const path = [
    { op: 'draw_screen', action: 'show', strokes: 'red 3 20,30 40,70' },
    { op: 'annotate_screen', boxes: [{ x: 1, y: 1, x2: 5, y2: 6 }] },
    { op: 'explain_screen', x: 2, y: 2, x2: 5, y2: 6, text: 'private explanation' },
    { op: 'draw_screen', action: 'clear' }, { op: 'check' }, completed,
  ]
  const logs = []
  const { c, calls, errors } = setup(t, async ({ messages, role, steps }) => {
    if (steps.length >= 4 || role === 'slow') assert.match(JSON.stringify(messages), /rendered/)
    return path.shift()
  })
  const call = c.host.call
  c.host.call = async a => (await call(a)) ?? { rendered: true, count: 1, boxes: 1 }
  c.logger = { info: (event, fields) => logs.push({ event, ...fields }) }
  await c.submit('draw and explain')
  assert.deepEqual(errors, [])
  assert.deepEqual(calls.filter(op => op !== 'frame'),
    ['start', 'draw_screen', 'annotate_screen', 'explain_screen', 'clear_annotations', 'stop'])
  assert.equal(logs.filter(l => l.rendered).length, 4)
  const actions = logs.filter(l => l.rendered)
  assert.deepEqual(actions.map(l=>l.overlayAction), ["show","add","add","clear"])
  assert.equal(actions[1].actionDefaulted,true)
  assert.equal(actions[3].requestedOp,"draw_screen")
  assert.doesNotMatch(JSON.stringify(logs), /private explanation|red 3/)
})

test('drawing validation returns safe feedback to the fast model before retrying', async t => {
  const draw = { op: 'draw_screen', action: 'show', strokes: 'red 3 0,0 100,200' }
  const decisions = [{ ...draw, strokes: 'bad stroke' }, draw, { op: 'check' }, completed]
  const logs = []
  const { c, errors, deliveries } = setup(t, async ({ messages }) => {
    if (decisions.length === 3) assert.match(JSON.stringify(messages), /stroke_format/)
    return decisions.shift()
  })
  const call = c.host.call
  c.host.call = async a => {
    if (a.strokes === 'bad stroke') throw Error('Invalid stroke')
    if (a.op === 'draw_screen') return { rendered: true, strokes: 1 }
    return call(a)
  }
  c.logger = { info: (event, fields) => logs.push({ event, ...fields }) }
  await c.submit('draw')
  assert.deepEqual(errors, [])
  assert.equal(deliveries.at(-1).reason, 'completed')
  assert.equal(logs.find(l => l.status === 'error').errorCode, 'stroke_format')
  assert.doesNotMatch(JSON.stringify(logs), /bad stroke/)
})

test('new runs reuse the same pair of brain sessions', async t => {
  const logs = []
  const { c } = setup(t, async ({role}) => role === 'fast' ? {op:'check'} : completed)
  c.logger = { info: (event, fields) => logs.push({event,...fields}) }
  await c.submit('draw')
  await c.submit('add ears', { turnId: '2' })
  const [first,next] = logs.filter(l=>l.event==='computer_use.start')
  assert.equal(first.createReason,'first_instruction')
  assert.equal(next.previousRunId,first.runId)
  assert.equal(next.previousExitReason,'completed')
  assert.equal(next.sessionsReused,true)
  assert.notEqual(next.runId,first.runId)
  assert.ok(next.sincePreviousExitMs >= 0)
  assert.notEqual(first.fastSessionId,first.slowSessionId)
  assert.equal(first.fastSessionId,next.fastSessionId)
  assert.equal(first.slowSessionId,next.slowSessionId)
})

test('reconnect retains desktop context, new session and mode off erase it', () => {
  const store = new DesktopConversationStore()
  const first = store.select('owner','one')
  first.fast.observe(frame)
  first.slow.record({ user: 'old' })
  assert.equal(store.select('owner','one'),first)
  const second = store.select('owner','two')
  assert.notEqual(first,second)
  assert.equal(first.fast.snapshot({}).frames.length,0)
  assert.doesNotMatch(JSON.stringify(first.slow.snapshot({})),/old/)
  assert.equal(second.reason,'new_session')
  store.reset('mode_off')
  const third = store.select('owner','two')
  assert.notEqual(second,third)
  assert.equal(third.reason,'mode_off')
  assert.notEqual(third,store.select('another','two'))
})

test('hosts supply independent frame limits and explicit model credentials', () => {
  const store = new DesktopConversationStore({ fastFrames: 1, slowFrames: 2 })
  const session = store.select('owner', 'one')
  for (let time = 1; time <= 3; time++) {
    session.fast.observe({ ...frame, time })
    session.slow.observe({ ...frame, time })
  }
  assert.deepEqual(session.fast.snapshot({}).frames.map(f => f.time), [3])
  assert.deepEqual(session.slow.snapshot({}).frames.map(f => f.time), [2, 3])
  assert.throws(() => new DesktopConversationStore({ fastFrames: 0 }).select('owner', 'one'), /frames/)
  assert.throws(() => createComputerModel(), /configuration/)
})
