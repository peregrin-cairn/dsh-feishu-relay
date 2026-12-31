import test from 'node:test'
import assert from 'node:assert/strict'
import { createNoticeCenter, NOTICE_ROUTE, registerNoticeRoute } from '../src/notice-center.js'

function routeServer() {
  const routes = []
  return {
    routes,
    register(definition) {
      routes.push(definition)
      return () => {}
    },
  }
}

const owner = { principal: { kind: 'owner' } }

test('通知路由每次请求都读取当前审批超时', async () => {
  const server = routeServer()
  let approvalTimeoutMs = 600_000
  const dispose = registerNoticeRoute(server, {
    notices: createNoticeCenter(),
    listWatched: () => [],
    channel: () => 'ready',
    approvalTimeoutMs: () => approvalTimeoutMs,
    setWatched: async () => {},
    webPollMs: 2000,
    webToastMs: 10000,
  })
  const read = server.routes.find(route => route.path === NOTICE_ROUTE)
  assert.ok(read !== undefined)

  const first = await read.resource(new Request(`http://localhost${NOTICE_ROUTE}`), owner)
  assert.equal((await first.json()).approvalTimeoutMs, 600_000)
  approvalTimeoutMs = 120_000
  const second = await read.resource(new Request(`http://localhost${NOTICE_ROUTE}`), owner)
  assert.equal((await second.json()).approvalTimeoutMs, 120_000)
  dispose()
})

test('通知路由仍支持直接传入数值，并只向 owner 返回内容', async () => {
  const server = routeServer()
  registerNoticeRoute(server, {
    notices: createNoticeCenter(),
    approvalTimeoutMs: 300_000,
    webPollMs: 2000,
    webToastMs: 10000,
  })
  const read = server.routes.find(route => route.path === NOTICE_ROUTE)
  assert.ok(read !== undefined)
  const ok = await read.resource(new Request(`http://localhost${NOTICE_ROUTE}`), owner)
  assert.equal((await ok.json()).approvalTimeoutMs, 300_000)
  const denied = await read.resource(new Request(`http://localhost${NOTICE_ROUTE}`), { principal: { kind: 'guest' } })
  assert.equal(denied.status, 403)
})
