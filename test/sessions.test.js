import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionLookup } from '../src/sessions.js'

test('titleOf 优先使用列表行携带的投影标题，不额外读取 projections', async () => {
  let projectionsCalls = 0
  const lookup = createSessionLookup({
    sessionController: {
      list: async () => ({ items: [{ sessionId: 's1', cwd: '/x/proj', projections: { values: { title: '任务一' } } }] }),
      projections: async () => {
        projectionsCalls += 1
        return { values: { title: '旧' } }
      },
    },
  })
  assert.equal(await lookup.titleOf('s1'), '任务一')
  assert.equal(projectionsCalls, 0)
})

test('列表行没有标题提示时回退 projections，再回退工作目录', async () => {
  const lookup = createSessionLookup({
    sessionController: {
      list: async () => ({ items: [{ sessionId: 's2', cwd: '/x/proj' }] }),
      projections: async () => ({ values: { title: null } }),
    },
  })
  assert.equal(await lookup.titleOf('s2'), 'proj')
})
