/* 回归测试：私聊/到期回合中 communicationActions 指向当前参与者时不得重复入列。
 * 根因：P3 新契约 communicationActions 归一时未移植 normalizeConversationAction 的
 * `participantId === currentParticipantId` 守卫，导致模型同时输出 interaction.reply
 * 与 communicationActions 时生成两条相同 outgoing-message（:e2 与 :e3），
 * :e3 滞留 pending 并在数分钟后被待投递补偿扫描二次发送。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeDecision, type RuntimeConfig, type SharedStoryConfig } from '../src/service'
import { decisionToScriptCommit } from '../src/script/commit-builder'
import type { NarrativeDecision } from '../src/types'

const now = new Date('2026-12-13T11:48:56.915Z')
const from = new Date('2026-12-13T11:28:56.904Z')
const runtime = {
  captureDirectMessages: true, autoCreate: true, ignoreCommandMessages: true, allowProactiveMessages: true,
  sweepIntervalMinutes: 5, minimumAdvanceMinutes: 30, maxStoriesPerSweep: 25, contextEntryLimit: 35,
  memoryLimit: 30, maxScriptCharacters: 8000, maxMessageCharacters: 2000,
  minimumDelayedReplySeconds: 3, maximumDelayedReplyMinutes: 240, cancelDelayedRepliesOnUserMessage: true,
} as RuntimeConfig
const shared = {
  autoEnrollParticipants: true, allowCrossConversationMessages: true, shareParticipantDetails: true,
  maxCrossConversationActions: 3, participantContextLimit: 6, managerAccounts: [],
} as SharedStoryConfig

test('intent-due 回合：communicationActions 指向当前参与者时跳过并记录 rejection，不生成重复 commit 事件', () => {
  const decision = normalizeDecision({
    script: '她把两张空镜压完发过去，敲：<say id="a1">两张空镜也压了，一起发你，凑个整</say>',
    interaction: { seen: false, reply: { mode: 'immediate', content: '两张空镜也压了，一起发你，凑个整' } },
    communicationActions: [
      { id: 'a1', target: { kind: 'participant', id: 'alice' }, timing: 'now' },
    ],
  } as never, from, now, true, runtime, shared, 'alice', new Set(['alice', 'bob']), new Set(), 'intent-due')

  assert.equal(decision.crossConversationActions.length, 0)
  assert.ok(decision.communicationActionRejections?.includes('a1:current-participant-uses-interaction-reply'))

  const commit = decisionToScriptCommit({
    storyId: 'story:1',
    participantId: 'alice',
    phase: 'intent-due',
    from,
    now,
    decision,
  })
  const outgoing = commit.events.filter(event => event.kind === 'outgoing-message')
  assert.equal(outgoing.length, 1)
  assert.equal(outgoing[0].content, '两张空镜也压了，一起发你，凑个整')
})

test('user-message 回合：communicationActions 同时含当前参与者与其他参与者时只过滤当前参与者', () => {
  const decision = normalizeDecision({
    script: '她先回了他：<say id="a1">收到</say>，又顺手给 bob 发了句：<say id="a2">明天见</say>',
    interaction: { seen: true, reply: { mode: 'immediate', content: '收到' } },
    communicationActions: [
      { id: 'a1', target: { kind: 'participant', id: 'alice' }, timing: 'now' },
      { id: 'a2', target: { kind: 'participant', id: 'bob' }, timing: 'now' },
    ],
  } as never, from, now, true, runtime, shared, 'alice', new Set(['alice', 'bob']), new Set(), 'user-message')

  assert.equal(decision.crossConversationActions.length, 1)
  assert.equal(decision.crossConversationActions[0].participantId, 'bob')
  assert.equal(decision.crossConversationActions[0].content, '明天见')
  assert.ok(decision.communicationActionRejections?.includes('a1:current-participant-uses-interaction-reply'))
})

test('communicationActions 的 timing=future 指向当前参与者时仍正常生成 contact-plan 意图', () => {
  const dueAt = new Date(now.getTime() + 60 * 60_000).toISOString()
  const decision = normalizeDecision({
    script: '她想着过会儿再跟对方说一声：<say id="a1">晚点再聊</say>',
    interaction: { seen: true, reply: { mode: 'none' } },
    communicationActions: [
      { id: 'a1', target: { kind: 'participant', id: 'alice' }, timing: 'future', dueAt },
    ],
  } as never, from, now, true, runtime, shared, 'alice', new Set(['alice']), new Set(), 'user-message')

  assert.equal(decision.crossConversationActions.length, 0)
  assert.ok(decision.intents.some(intent => intent.type === 'contact-plan' && intent.participantId === 'alice'))
})

test('advance 回合（无 currentParticipantId）：communicationActions 指向任意允许参与者正常保留', () => {
  const decision = normalizeDecision({
    script: '她拿起手机发了条消息：<say id="a1">出片了</say>',
    communicationActions: [
      { id: 'a1', target: { kind: 'participant', id: 'alice' }, timing: 'now' },
    ],
  } as never, from, now, true, runtime, shared, '', new Set(['alice']), new Set(), 'advance')

  assert.equal(decision.crossConversationActions.length, 1)
  assert.equal(decision.crossConversationActions[0].participantId, 'alice')
  assert.equal(decision.crossConversationActions[0].content, '出片了')
})

test('decisionToScriptCommit 纵深防御：即使外部传入重复 crossConversationActions 也不生成两条相同 outgoing-message', () => {
  const decision: NarrativeDecision = {
    script: '她敲：两张空镜也压了，一起发你，凑个整',
    interaction: { seen: false, reply: { mode: 'immediate', content: '两张空镜也压了，一起发你，凑个整' } },
    memories: [],
    intents: [],
    intentUpdates: [],
    browserIntents: [],
    crossConversationActions: [
      { participantId: 'alice', mode: 'immediate', content: '两张空镜也压了，一起发你，凑个整' },
    ],
  }
  const commit = decisionToScriptCommit({
    storyId: 'story:1',
    participantId: 'alice',
    phase: 'intent-due',
    from,
    now,
    decision,
  })
  const outgoing = commit.events.filter(event => event.kind === 'outgoing-message')
  assert.equal(outgoing.length, 1)
})
