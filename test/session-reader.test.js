import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionReader } from '../src/session-reader.js'
import { createDeliverables } from '../src/deliverables.js'

const eventsPage = () => ({
  records: [
    { event: { type: 'user/message', data: { content: [{ type: 'text', text: '请修一下' }] } } },
    { event: { type: 'tool/call', data: { callId: 'c1', name: 'pwsh', arguments: '{"command":"git status"}' } } },
    { event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '修好了。' }] } } } },
  ],
})

test('同一会话的重复事件读取命中短 TTL 缓存', async () => {
  let calls = 0
  const sessionsApi = { events: async () => { calls += 1; return eventsPage() } }
  const reader = createSessionReader({ sessionsApi, workdir: process.cwd(), config: {} })
  await reader.readTurn('s1')
  await reader.progressOf('s1')
  assert.equal(calls, 1)
})

test('attachMaxFiles=0 时不发送任何轮次文件', async () => {
  const sent = []
  const sessionsApi = { events: async () => eventsPage() }
  const reader = createSessionReader({
    sessionsApi,
    workdir: process.cwd(),
    config: {},
  })
  const deliverables = createDeliverables({
    reader,
    bridge: { sendFile: async (file) => { sent.push(file) } },
    config: { attachFiles: true, attachMaxFiles: 0, attachMaxFileBytes: 1024 },
    workdir: process.cwd(),
  })
  await deliverables('s1', 'k')
  assert.deepEqual(sent, [])
})

test('backgroundChars=0 时不返回提问背景', async () => {
  const sessionsApi = { events: async () => eventsPage() }
  const reader = createSessionReader({ sessionsApi, workdir: process.cwd(), config: { backgroundChars: 0 } })
  assert.equal(await reader.contextTail('s1'), undefined)
})

test('DSH 0.4 的 tool/result 用 message.toolCallId 判断已完成调用', async () => {
  const sessionsApi = {
    events: async () => ({
      records: [
        { event: { type: 'tool/call', data: { callId: 'c1', name: 'pwsh', arguments: '{"command":"a"}' } } },
        { event: { type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'done' }] } } } },
        { event: { type: 'tool/call', data: { callId: 'c2', name: 'pwsh', arguments: '{"command":"b"}' } } },
      ],
    }),
  }
  const reader = createSessionReader({ sessionsApi, workdir: process.cwd(), config: {} })
  assert.equal(await reader.lookupArgs(undefined, 's1', 'pwsh'), '{"command":"b"}')
})

test('旧版 tool/result 的 data.callId 仍能识别已完成调用', async () => {
  const sessionsApi = {
    events: async () => ({
      records: [
        { event: { type: 'tool/call', data: { callId: 'c1', name: 'pwsh', arguments: '{"command":"a"}' } } },
        { event: { type: 'tool/result', data: { callId: 'c1' } } },
        { event: { type: 'tool/call', data: { callId: 'c2', name: 'pwsh', arguments: '{"command":"b"}' } } },
      ],
    }),
  }
  const reader = createSessionReader({ sessionsApi, workdir: process.cwd(), config: {} })
  assert.equal(await reader.lookupArgs(undefined, 's1', 'pwsh'), '{"command":"b"}')
})
