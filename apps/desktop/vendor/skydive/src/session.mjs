import { randomUUID } from 'node:crypto'

export function frameLimit(value, fallback) {
  const n = Number(value ?? fallback)
  if (!Number.isInteger(n) || n < 1 || n > 32) throw Error('Expected 1 to 32 frames')
  return n
}

// A conversation can outlive a particular agent or transport.
export class ComputerConversation {
  history = []
  ids = { fastSessionId: randomUUID(), slowSessionId: randomUUID() }

  constructor({ reason = 'first_instruction', fastFrames, slowFrames } = {}) {
    this.reason = reason
    this.fast = new ComputerSession(frameLimit(fastFrames, 5))
    this.slow = new ComputerSession(frameLimit(slowFrames, 10))
  }
}

export class DesktopConversationStore {
  constructor({ fastFrames, slowFrames } = {}) {
    this.fastFrames = fastFrames
    this.slowFrames = slowFrames
  }

  select(ownerId, sessionId, logger) {
    if (this.current && (this.current.ownerId !== ownerId || this.current.sessionId !== sessionId)) {
      this.reset('new_session', logger)
    }
    if (!this.current) {
      const { fastFrames, slowFrames, reason } = this
      this.current = { ownerId, sessionId, memory: new ComputerConversation({ fastFrames, slowFrames, reason }) }
    }
    return this.current.memory
  }

  reset(reason, logger) {
    this.reason = reason
    if (!this.current) return
    const { memory } = this.current
    this.current = null
    memory.fast.clear()
    memory.slow.clear()
    memory.history.length = 0
    logger?.info('computer_use.session_reset', { ...memory.ids, reason })
  }
}

// Kit: keep whole request/reply pairs. Reserve one system message and one
// current user request within SkydiveInputSchema's 256-message limit.
const maxPairs = 127

// One journal per brain. Text never points to image bytes:
// evicting an image leaves its timestamp, coordinates and action index intact.
export class ComputerSession {
  constructor(limit = 5) { this.limit = limit }

  #turns = [{ records: [] }]
  #images = new Map()

  record(event) {
    const record = { text: JSON.stringify(event), instruction: typeof event.user === 'string' }
    this.#turns.at(-1).records.push(record)
    return record
  }

  reply(decision) {
    this.#turns.at(-1).reply = JSON.stringify(decision)
    if (this.#turns.length > maxPairs) {
      const { records } = this.#turns.shift()
      for (const record of records) this.#images.delete(record)
      // Preserve the goal and user corrections in their original order.
      this.#turns[0].records.unshift(...records.filter(record => record.instruction))
    }
    this.#turns.push({ records: [] })
  }

  observe(frame) {
    const { width, height, time, x, y, actionCount } = frame
    const record = this.record({ observation: { width, height, time, cursorX: x, cursorY: y, actionCount } })
    this.#images.set(record, frame)
    if (this.#images.size > this.limit) this.#images.delete(this.#images.keys().next().value)
  }

  snapshot(request) {
    // Build an immutable request view. A slow request may still be reading
    // its images while more actions and observations arrive.
    const messages = []
    const append = (text, image) => {
      if (messages.at(-1)?.role !== 'user') messages.push({ role: 'user', content: [] })
      const parts = messages.at(-1).content
      if (parts.at(-1)?.type === 'text' && parts.at(-1).text.length + text.length < 64000) parts.at(-1).text += '\n' + text
      else parts.push({ type: 'text', text })
      if (image) parts.push({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + image.data } })
    }
    for (const { records, reply } of this.#turns) {
      for (const record of records) append(record.text, this.#images.get(record))
      if (reply) messages.push({ role: 'assistant', content: reply })
    }
    append(JSON.stringify(request))
    return { messages, frames: [...this.#images.values()] }
  }

  clear() {
    this.#images.clear()
    this.#turns = [{ records: [] }]
  }
}
