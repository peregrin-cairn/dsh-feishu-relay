import test from 'node:test'
import assert from 'node:assert/strict'
import { parseReply } from '../src/parse.js'

const q = { id: 'q1', options: [{ label: '继续' }, { label: '停止' }] }
const multi = { id: 'q2', multiSelect: true, options: [{ label: '甲' }, { label: '乙' }, { label: '丙' }] }
const free = { id: 'q3' }

test('序号单选', () => assert.deepEqual(parseReply('2', q), { id: 'q1', selected: ['停止'] }))
test('序号多选与去重', () => assert.deepEqual(parseReply('1,3，3', multi), { id: 'q2', selected: ['甲', '丙'] }))
test('原文命中', () => assert.deepEqual(parseReply('继续', q), { id: 'q1', selected: ['继续'] }))
test('自由文本', () => assert.deepEqual(parseReply('改成方案 B', q), { id: 'q1', selected: [], custom: '改成方案 B' }))
test('无选项问题一律自定义', () => assert.deepEqual(parseReply('随便', free), { id: 'q3', selected: [], custom: '随便' }))
test('越界序号返回 null', () => assert.equal(parseReply('9', q), null))
test('空回复返回 null', () => assert.equal(parseReply('  ', q), null))
