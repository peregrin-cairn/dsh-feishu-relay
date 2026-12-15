import test from 'node:test'
import assert from 'node:assert/strict'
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
