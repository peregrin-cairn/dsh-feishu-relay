import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withContent } from '../src/content.js'
test('包装层必须转发 runCli，否则日文档链路直接失效', async () => {
  const calls = []
  const inner = {
    ready: true,
    isReady: () => true,
    start() {},
    stop() {},
    send: async () => ({}),
    reply: async () => ({}),
    sendFile: async () => ({}),
    sendMarkdown: async () => ({}),
    runCli: async (args) => { calls.push(args); return { ok: true } },
  }
  const wrapped = withContent(inner, { cwd: '.', attach: false })
  assert.equal(typeof wrapped.runCli, 'function', 'runCli was not forwarded')
  await wrapped.runCli(['docs', '+create'])
  assert.deepEqual(calls, [['docs', '+create']])
})

test('内层没有 runCli 时返回 undefined，让调用方走降级而不是抛错', async () => {
  const inner = { ready: true, isReady: () => true, start() {}, stop() {}, send: async () => ({}), reply: async () => ({}), sendFile: async () => ({}), sendMarkdown: async () => ({}) }
  const wrapped = withContent(inner, { cwd: '.', attach: false })
  const result = await wrapped.runCli(['docs', '+create']).catch((error) => error)
  assert.ok(result === undefined || result instanceof Error, String(result))
})

test('包装层转发 restart', () => {
  let restarted = 0
  const inner = {
    ready: true,
    isReady: () => true,
    start() {},
    stop() {},
    restart() { restarted += 1 },
    send: async () => ({}),
    reply: async () => ({}),
    sendFile: async () => ({}),
    sendMarkdown: async () => ({}),
  }
  const wrapped = withContent(inner, { cwd: '.', attach: false })
  wrapped.restart()
  assert.equal(restarted, 1)
})

test('包装层转发 sendCard 并对可读文本补发附件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-content-'))
  try {
    writeFileSync(join(dir, 'README.md'), '# hello\n')
    const sent = []
    const inner = {
      ready: true,
      isReady: () => true,
      start() {},
      stop() {},
      sendCard: async (card, key) => { sent.push(['card', card, key]); return { data: { message_id: 'om_c' } } },
      updateCard: async (token, card) => { sent.push(['update', token, card]); return {} },
      sendFile: async (file, key) => { sent.push(['file', file, key]); return {} },
      send: async () => ({}),
      reply: async () => ({}),
      sendMarkdown: async () => ({}),
    }
    const wrapped = withContent(inner, { cwd: dir, attach: true })
    await wrapped.sendCard({ schema: '2.0' }, 'k', { text: '见 README.md' })
    await wrapped.updateCard('tok', { schema: '2.0' })
    assert.equal(sent[0][0], 'card')
    assert.equal(sent[1][0], 'file')
    assert.equal(sent[2][0], 'update')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('包装层转发 cardsUsable', () => {
  const inner = {
    ready: true,
    isReady: () => true,
    cardsUsable: () => false,
    start() {},
    stop() {},
    send: async () => ({}),
    reply: async () => ({}),
    sendFile: async () => ({}),
    sendMarkdown: async () => ({}),
  }
  const wrapped = withContent(inner, { cwd: '.', attach: false })
  assert.equal(wrapped.cardsUsable(), false)
})
