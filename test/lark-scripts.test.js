/**
 * The audit scripts' conversation lookup.
 *
 * These scripts used to read a `chatId` out of the profile patch, then an
 * `ownerOpenId` field. Neither exists: the relay acts for whoever signed in through
 * `@deepseek-ai/dsh-feishu`, and the conversation's id is something the plugin
 * discovers on its first send. The audit reads that recorded id, so it points at the
 * same thread the person sees and never asks anyone to configure one.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverChatId, ownerHint } from '../scripts/lark.mjs'

function stateDirWith(state) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-state-'))
  if (state !== undefined) writeFileSync(join(dir, 'state.json'), JSON.stringify(state))
  return dir
}

test('the id the plugin recorded is what the audit reads', () => {
  const dir = stateDirWith({ chatId: 'oc_example', watched: [] })
  try {
    assert.equal(discoverChatId({ stateDir: dir }), 'oc_example')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a state file without the field yields nothing, not a guess', () => {
  // Before the first send there is no conversation id; inventing one would audit the
  // wrong thread or none at all.
  const dir = stateDirWith({ watched: ['session-1'] })
  try {
    assert.equal(discoverChatId({ stateDir: dir }), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a missing or unreadable state file yields nothing and does not throw', () => {
  const dir = stateDirWith(undefined)
  try {
    assert.equal(discoverChatId({ stateDir: dir }), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(discoverChatId({ stateDir: join(tmpdir(), 'relay-absent-state') }), '')
})

test('a value that is not a chat id is refused', () => {
  const dir = stateDirWith({ chatId: 'ou_wrong_shape' })
  try {
    assert.equal(discoverChatId({ stateDir: dir }), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the hint names sign-in and the run that records the conversation', () => {
  const hint = ownerHint(['/profiles/web'])
  assert.match(hint, /dsh-feishu/)
  assert.match(hint, /登录/)
  assert.match(hint, /--chat-id/)
  assert.doesNotMatch(hint, /ownerOpenId/)
})
