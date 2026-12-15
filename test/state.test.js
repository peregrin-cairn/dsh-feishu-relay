import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStateStore } from '../src/state.js'

const dir = () => mkdtempSync(join(tmpdir(), 'relay-'))

test('游标两阶段：重复消息被拒', async () => {
  const s = createStateStore({ dir: dir() })
  await s.load()
  assert.equal(await s.beginMessage('om_1'), true)
  assert.equal(await s.beginMessage('om_1'), false)
  await s.finishMessage('om_1')
  const reloaded = createStateStore({ dir: s.dir })
  await reloaded.load()
  assert.equal(await reloaded.beginMessage('om_1'), false)
})

test('processing 消息重启后不重放', async () => {
  const d = dir()
  const a = createStateStore({ dir: d })
  await a.load()
  await a.beginMessage('om_processing')
  const b = createStateStore({ dir: d })
  await b.load()
  assert.equal(await b.beginMessage('om_processing'), false)
})

test('请求可按飞书消息查找并改状态', async () => {
  const s = createStateStore({ dir: dir() })
  await s.load()
  await s.putRequest({ requestId: 'r1', sessionId: 's1', kind: 'question', feishuMessageIds: ['om_q'] })
  assert.equal((await s.findByFeishuMessage('om_q')).requestId, 'r1')
  await s.setRequestState('r1', 'answered')
  assert.equal((await s.findByFeishuMessage('om_q')).state, 'answered')
})

test('单实例锁：占用中拒绝，释放后可取', async () => {
  const d = dir()
  const a = createStateStore({ dir: d })
  await a.acquireLock()
  const b = createStateStore({ dir: d, pid: 999999, isAlive: () => true })
  await assert.rejects(() => b.acquireLock(), /already running/)
  await a.releaseLock()
  await b.acquireLock()
})

test('值守名单持久化', async () => {
  const d = dir()
  const a = createStateStore({ dir: d })
  await a.load()
  await a.watch('s1')
  assert.equal(a.isWatched('s1'), true)
  assert.deepEqual(a.watchedSessions(), ['s1'])
  const b = createStateStore({ dir: d })
  await b.load()
  assert.equal(b.isWatched('s1'), true)
  await b.unwatch('s1')
  assert.equal(b.isWatched('s1'), false)
})

test('日文档映射必须落盘：重载后不能忘掉当天那份文档', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-docs-'))
  try {
    const first = createStateStore({ dir })
    await first.load()
    await first.setDoc('sess:2026-12-06', { token: 'doccn1', url: 'https://x/docx/doccn1', count: 3 })

    // A reload builds a brand-new store from the same directory.
    const second = createStateStore({ dir })
    await second.load()
    assert.deepEqual(await second.getDoc('sess:2026-12-06'), { token: 'doccn1', url: 'https://x/docx/doccn1', count: 3 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('没有记录时 getDoc 返回 undefined，而不是抛错', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-docs-'))
  try {
    const store = createStateStore({ dir })
    await store.load()
    assert.equal(await store.getDoc('missing'), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('setDoc 覆盖同一天同一会话的记录，不累积', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-docs-'))
  try {
    const store = createStateStore({ dir })
    await store.load()
    await store.setDoc('k', { token: 'a', url: 'u1', count: 1 })
    await store.setDoc('k', { token: 'a', url: 'u1', count: 2 })
    assert.equal((await store.getDoc('k')).count, 2)
    const persisted = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
    assert.equal(Object.keys(persisted.docs).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('the conversation id is recorded once and survives a reload', async () => {
  // Nobody configures it: the first send reports it, and the audit scripts read it.
  const dir = mkdtempSync(join(tmpdir(), 'relay-state-chat-'))
  try {
    const first = createStateStore({ dir })
    await first.load()
    assert.equal(first.getChatId(), '')
    await first.setChatId('oc_example')
    assert.equal(first.getChatId(), 'oc_example')

    const reloaded = createStateStore({ dir })
    await reloaded.load()
    assert.equal(reloaded.getChatId(), 'oc_example')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a blank conversation id clears the recorded chat and a repeated id is a no-op', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-state-chat2-'))
  try {
    const store = createStateStore({ dir })
    await store.load()
    await store.setChatId('oc_example')
    const written = readFileSync(join(dir, 'state.json'), 'utf8')
    await store.setChatId('oc_example')
    assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), written)
    await store.setChatId('')
    assert.equal(store.getChatId(), '')
    const reloaded = createStateStore({ dir })
    await reloaded.load()
    assert.equal(reloaded.getChatId(), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('每一条发出的消息都记下所属会话，引用它回复才能定位', async () => {
  // The watch notice says "quote this and reply to send an instruction", and that
  // card is not a pending request; without this map the reply has no target.
  const dir = mkdtempSync(join(tmpdir(), 'relay-state-out-'))
  try {
    const store = createStateStore({ dir })
    await store.load()
    await store.rememberMessage('om_watch', 'session-1')
    assert.equal(store.findSessionByFeishuMessage('om_watch'), 'session-1')

    const reloaded = createStateStore({ dir })
    await reloaded.load()
    assert.equal(reloaded.findSessionByFeishuMessage('om_watch'), 'session-1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('未记录的消息不冒充任何会话', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-state-out2-'))
  try {
    const store = createStateStore({ dir })
    await store.load()
    assert.equal(store.findSessionByFeishuMessage('om_unknown'), undefined)
    await store.rememberMessage('', 'session-1')
    assert.equal(store.findSessionByFeishuMessage(''), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('过期的消息记录随保留期清理，文件不会无限增长', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-state-out3-'))
  try {
    const store = createStateStore({ dir, retentionMs: 1000, now: () => Date.now() })
    await store.load()
    await store.rememberMessage('om_old', 'session-1')
    // Rewrite with an old timestamp through the same public surface.
    await store.rememberMessage('om_old', 'session-1', { at: Date.now() - 60_000 })
    assert.equal(store.findSessionByFeishuMessage('om_old'), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
