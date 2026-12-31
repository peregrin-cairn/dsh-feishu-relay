import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeishuBridge, parseEventLine, acceptEvent, buildSendArgs } from '../src/bridge.js'

// The plugin no longer asks for a chat id: it sends to the owner's open id, and it
// accepts only that person's private messages.
const cfg = { ownerOpenId: 'ou_owner' }
const base = {
  chat_id: 'oc_1',
  chat_type: 'p2p',
  sender_id: 'ou_owner',
  sender_type: 'user',
  message_id: 'om_1',
  content: '继续',
}

test('解析 NDJSON 行', () => assert.deepEqual(parseEventLine('{"message_id":"om_1"}'), { message_id: 'om_1' }))
test('非 JSON 行返回 null', () => assert.equal(parseEventLine('[event] ready'), null))

test('接受本人发来的私聊消息', () => assert.equal(acceptEvent(base, cfg), true))
test('拒绝机器人消息', () => assert.equal(acceptEvent({ ...base, sender_type: 'bot' }, cfg), false))
test('拒绝他人消息', () => assert.equal(acceptEvent({ ...base, sender_id: 'ou_other' }, cfg), false))
test('拒绝空内容', () => assert.equal(acceptEvent({ ...base, content: '' }, cfg), false))

test('拒绝群聊消息，即使发送者是本人', () => {
  // In a group, everyone else can read the bot's cards and the reply box; the relay
  // only ever ran in the private conversation with the bot, and this keeps that.
  assert.equal(acceptEvent({ ...base, chat_type: 'group' }, cfg), false)
})

test('缺少 chat_type 时不接受：无法证明是私聊', () => {
  const { chat_type: _dropped, ...withoutType } = base
  assert.equal(acceptEvent(withoutType, cfg), false)
})

test('没有 owner 时一律拒绝，不会退回成「任意人」', () => {
  assert.equal(acceptEvent(base, { ownerOpenId: '' }), false)
  assert.equal(acceptEvent(base, {}), false)
})

test('纯文本发送用 --text，markdown 发送用 --markdown', () => {
  const textArgs = buildSendArgs({ userId: 'ou_owner', text: 'hi', key: 'k1' })
  assert.ok(textArgs.includes('--text'), textArgs.join(' '))
  assert.ok(!textArgs.includes('--markdown'), textArgs.join(' '))

  const mdArgs = buildSendArgs({ userId: 'ou_owner', text: '**hi**', key: 'k2', markdown: true })
  assert.ok(mdArgs.includes('--markdown'), mdArgs.join(' '))
  assert.ok(!mdArgs.includes('--text'), mdArgs.join(' '))
})

test('两种发送都带 --json 与幂等键，按 open id 投递', () => {
  for (const markdown of [false, true]) {
    const args = buildSendArgs({ userId: 'ou_owner', text: 'x', key: 'idem-1', markdown })
    assert.ok(args.includes('--json'), args.join(' '))
    assert.equal(args[args.indexOf('--idempotency-key') + 1], 'idem-1')
    assert.equal(args[args.indexOf('--user-id') + 1], 'ou_owner')
    // A chat id would pin the plugin to one conversation that the user had to look up.
    assert.ok(!args.includes('--chat-id'), args.join(' '))
  }
})

test('一次成功发送会把会话 id 交给调用方，审计脚本靠它读同一条会话', async () => {
  // The first send to an open id creates the private conversation, and nothing else
  // in the plugin can learn its id — so the response is the only source.
  const seen = []
  const subprocess = {
    spawn: () => {
      const done = Promise.resolve({ exitCode: 0 })
      return {
        stdout: { on: (_event, handler) => handler('{"data":{"chat_id":"oc_example"}}') },
        stderr: { on: () => {} },
        done,
      }
    },
  }
  const bridge = createFeishuBridge({
    subprocess,
    config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example' },
    onChatId: (chatId) => seen.push(chatId),
  })
  await bridge.send('hi', 'key-1')
  assert.deepEqual(seen, ['oc_example'])
})

test('响应里没有会话 id 时不会编一个', async () => {
  const seen = []
  const subprocess = {
    spawn: () => ({
      stdout: { on: (_event, handler) => handler('{"data":{}}') },
      stderr: { on: () => {} },
      done: Promise.resolve({ exitCode: 0 }),
    }),
  }
  const bridge = createFeishuBridge({
    subprocess,
    config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example' },
    onChatId: (chatId) => seen.push(chatId),
  })
  await bridge.send('hi', 'key-2')
  assert.deepEqual(seen, [])
})

test('restart 为新的应用凭据重开事件消费者', async () => {
  // `config init --new` replaces the CLI configuration, so a consumer started before
  // the change keeps the previous app's credentials and stops receiving.
  const spawned = []
  let terminated = 0
  const subprocess = {
    spawn: () => {
      spawned.push(1)
      return {
        stdout: { on: () => {} },
        stderr: { on: () => {} },
        terminate: () => { terminated += 1 },
        done: new Promise(() => {}),
      }
    },
  }
  const bridge = createFeishuBridge({ subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example' } })
  bridge.start()
  assert.equal(spawned.length, 1)
  bridge.restart()
  assert.equal(terminated, 1, 'the previous consumer is terminated before the new one starts')
  assert.equal(spawned.length, 2)
  bridge.stop()
})

test('restart 之后 stop 仍然生效', async () => {
  let spawned = 0
  const subprocess = {
    spawn: () => {
      spawned += 1
      return { stdout: { on: () => {} }, stderr: { on: () => {} }, terminate: () => {}, done: new Promise(() => {}) }
    },
  }
  const bridge = createFeishuBridge({ subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example' } })
  bridge.start()
  bridge.restart()
  bridge.stop()
  // A stop after a restart must not leave the consumer respawning on its own.
  assert.equal(spawned, 2)
})

test('restart 后旧 handle 结束不会再次 spawn', async () => {
  const spawned = []
  const resolvers = []
  const subprocess = {
    spawn: () => {
      spawned.push(1)
      const done = new Promise((resolve) => resolvers.push(resolve))
      return { stdout: { on: () => {} }, stderr: { on: () => {} }, terminate: () => {}, done }
    },
  }
  const bridge = createFeishuBridge({ subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example' } })
  bridge.start()
  bridge.restart()
  resolvers[0]({ exitCode: 1 })
  // The old handle's retry backoff is 500ms; wait past it to prove no third spawn.
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(spawned.length, 2)
  bridge.stop()
})

test('interactiveCards 开启时同时启动文本与卡片两个事件消费者', () => {
  const args = []
  const subprocess = {
    spawn: ({ argv }) => {
      args.push(argv)
      return { stdout: { on: () => {} }, stderr: { on: () => {} }, terminate: () => {}, done: new Promise(() => {}) }
    },
  }
  const bridge = createFeishuBridge({
    subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example', interactiveCards: true },
  })
  bridge.start()
  const keys = args.map(argv => argv[3])
  assert.deepEqual(keys.sort(), ['card.action.trigger', 'im.message.receive_v1'])
  bridge.stop()
})

test('文本事件通道就绪即视为通道就绪，交互卡片单独看 cardsUsable', () => {
  const children = []
  const subprocess = {
    spawn: () => {
      const child = { stderrHandlers: [], stdout: { on: () => {} }, terminate: () => {}, done: new Promise(() => {}) }
      child.stderr = { on: (_e, fn) => child.stderrHandlers.push(fn) }
      children.push(child)
      return child
    },
  }
  const bridge = createFeishuBridge({
    subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example', interactiveCards: true },
  })
  bridge.start()
  for (const handler of children[0].stderrHandlers) handler('[event] ready event_key=im.message.receive_v1\n')
  assert.equal(bridge.isReady(), true)
  assert.equal(bridge.cardsUsable(), false)
  for (const handler of children[1].stderrHandlers) handler('[event] ready event_key=card.action.trigger\n')
  assert.equal(bridge.isReady(), true)
  assert.equal(bridge.cardsUsable(), true)
  bridge.stop()
})

test('卡片回调未在飞书后台订阅时：文本通道保持就绪、记录原因且不再重试', async () => {
  const children = []
  const logs = []
  const subprocess = {
    spawn: ({ argv }) => {
      const child = { argv, stderrHandlers: [], stdout: { on: () => {} }, terminate: () => {} }
      child.stderr = { on: (_e, fn) => child.stderrHandlers.push(fn) }
      child.done = new Promise((resolve) => { child.resolve = resolve })
      children.push(child)
      return child
    },
  }
  const bridge = createFeishuBridge({
    subprocess,
    config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example', interactiveCards: true },
    logger: { info: (text) => logs.push(text), warn: (text) => logs.push(text) },
  })
  bridge.start()
  const messageChild = children.find(child => child.argv.includes('im.message.receive_v1'))
  const cardChild = children.find(child => child.argv.includes('card.action.trigger'))
  for (const handler of messageChild.stderrHandlers) handler('[event] ready event_key=im.message.receive_v1\n')
  for (const handler of cardChild.stderrHandlers) {
    handler(JSON.stringify({
      ok: false,
      error: {
        type: 'validation',
        subtype: 'failed_precondition',
        message: 'EventKey card.action.trigger requires callbacks not subscribed in console: card.action.trigger',
      },
    }))
  }
  cardChild.resolve({ exitCode: 2 })
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(bridge.isReady(), true)
  assert.equal(bridge.cardsUsable(), false)
  assert.equal(children.length, 2, 'a validation failure must not be retried')
  assert.ok(logs.some(line => line.includes('not subscribed')), logs.join('\n'))
  bridge.restart()
  assert.equal(children.length, 4, 'restart retries both consumers')
  bridge.stop()
})

test('sendCard 使用 interactive 内容；updateCard 用临时文件并清理', async () => {
  const calls = []
  const subprocess = {
    spawn: ({ argv }) => {
      calls.push(argv)
      return {
        stdout: { on: (_event, handler) => handler('{"data":{}}') },
        stderr: { on: () => {} },
        done: Promise.resolve({ exitCode: 0 }),
      }
    },
  }
  const bridge = createFeishuBridge({
    subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example', interactiveCards: true }, whenReady: async () => {},
  })
  await bridge.sendCard({ schema: '2.0' }, 'k1')
  const send = calls.at(-1)
  assert.ok(send.includes('--msg-type'))
  assert.equal(send[send.indexOf('--msg-type') + 1], 'interactive')
  assert.ok(send.includes(JSON.stringify({ schema: '2.0' })))
  await bridge.updateCard('tok_1', { schema: '2.0' })
  const update = calls.at(-1)
  assert.equal(update[1], 'api')
  assert.equal(update[2], 'POST')
  assert.equal(update[3], '/open-apis/interactive/v1/card/update')
  assert.ok(update[update.indexOf('--data') + 1].startsWith('@'))
})
