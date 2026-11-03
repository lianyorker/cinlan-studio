import assert from 'node:assert/strict'
import { generationFailureKind, generationFailureMessage } from '../lib/generation-failure'

const prefix = '生成失败（status=failed，无明确可重试依据）: '
const truncated = prefix + '{"id":"private-task-id","user_id":"private-user","input":{"prompt":"Produce a polished, production-ready final image. Output canvas: 9:16. This explicitly re'
const unknown = generationFailureMessage(truncated, 'zh')
assert.match(unknown, /上游未提供明确原因/)
assert.match(unknown, /无法判断是否与提示词有关/)
assert.doesNotMatch(unknown, /private-|input|Produce|无明确可重试依据|[{}]/)

for (const input of [
  { prompt: 'content_policy_violation invalid size prompt too long' },
  { prompt: 'blocked by safety moderation', error: { code: 'content_policy_violation' } },
]) {
  const raw = prefix + JSON.stringify({ id: 'private-task-id', input, status: 'failed' })
  assert.equal(generationFailureKind(raw), 'unknown', 'Never classify submitted prompt content as an error')
}
assert.equal(generationFailureKind(truncated + 'content_policy_violation'), 'unknown')
assert.equal(generationFailureKind('HTTP 400', 'bad_response_status_code'), 'unknown')
assert.equal(generationFailureKind('Bad request', 'invalid_request_error'), undefined)
assert.equal(generationFailureKind('生成失败', '', { input: { prompt: 'invalid size' } }), 'unknown')
assert.equal(generationFailureKind(prefix + JSON.stringify({ input: { prompt: 'private-prompt' }, error: { code: 'content_policy_violation' } })), 'policy')
assert.equal(generationFailureKind('Failed', '', { error: { code: 'prompt_too_long' } }), 'promptLength')
const cycle: Record<string, unknown> = {}; cycle.error = cycle
assert.equal(generationFailureKind('生成失败', '', cycle), 'unknown')
assert.equal(generationFailureKind(prefix + '{"input":"' + 'x'.repeat(40000)), 'unknown')

for (const [message, kind] of [
  ['Your request was rejected by the safety system', 'policy'],
  ['内容审核未通过', 'policy'],
  ['The prompt is too long', 'promptLength'],
  ['提示词过长', 'promptLength'],
  ['prompt cannot be empty', 'promptInvalid'],
  ['invalid_prompt', 'promptInvalid'],
  ['$width must be one of 1024, 1536', 'size'],
  ['Invalid image size', 'size'],
  ['quality must be one of low, medium, high', 'quality'],
  ['invalid_quality', 'quality'],
] as const) {
  assert.equal(generationFailureKind(message), kind, message)
  for (const locale of ['zh', 'en', 'ja', 'ko']) {
    const formatted = generationFailureMessage(message, locale)
    assert.notEqual(formatted, message)
    assert.doesNotMatch(formatted, /[{}]|无明确可重试依据/)
  }
}
for (const message of ['Connect your account to generate.', 'Not enough credits.', 'The prompt exceeds 8000 characters. Shorten it before generating.', '提示词不能超过 8000 个字符，请缩短后再生成。', '请选择不为空且不超过 32 MB 的视频文件。', 'Image generation is not enabled for this group', 'Cancelled', '']) {
  assert.equal(generationFailureMessage(message, 'zh', { fallbackUnknown: true, preserve: [message] }), message, 'Preserve existing auth, local validation and cancellation notices')
}
assert.match(generationFailureMessage('Provider failed. request_id=secret prompt=private user prompt', 'zh', { fallbackUnknown: true }), /上游未提供明确原因/)
assert.doesNotMatch(generationFailureMessage('Provider failed. request_id=secret prompt=private user prompt', 'zh', { fallbackUnknown: true }), /secret|private|request_id/)
for (const kind of ['policy', 'promptLength', 'promptInvalid', 'size', 'quality', 'unknown'] as const) {
  const raw = kind === 'unknown' ? prefix : kind === 'policy' ? 'content_policy_violation' : kind === 'promptLength' ? 'prompt_too_long' : kind === 'promptInvalid' ? 'invalid_prompt' : kind === 'size' ? 'invalid image size' : 'invalid_quality'
  for (const locale of ['zh', 'en', 'ja', 'ko']) {
    const once = generationFailureMessage(raw, locale, { fallbackUnknown: true })
    assert.equal(generationFailureMessage(once, locale, { fallbackUnknown: true }), once, `${kind}/${locale} formatter must be idempotent`)
  }
}
assert.equal(generationFailureMessage('No available compatible accounts', 'zh', { noCompatibleAccounts: '暂无可调度账户' }), '暂无可调度账户')
assert.equal(generationFailureMessage(prefix + JSON.stringify({ input: { prompt: 'No available compatible accounts' } }), 'zh', { noCompatibleAccounts: '暂无可调度账户' }), unknown)
console.log('Generation failure presentation tests passed: truncated dumps, evidence-only causes, four locales, historical messages, local notices')
