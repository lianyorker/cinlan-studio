import assert from 'node:assert/strict'
import { studioHistoryOwnerScope } from '../lib/server/history-owner'
import type { StudioSession } from '../lib/server/session'

const secret = 'history-identity-regression-secret'
const account: StudioSession = { authMode: 'login', user: { id: 42, email: 'before@example.test' }, accessToken: 'session-one', apiKey: 'managed-key' }
const scope = studioHistoryOwnerScope(account, secret)
assert.match(scope, /^history_v1_[a-f0-9]{64}$/)
assert.equal(scope, studioHistoryOwnerScope({ ...account, user: { id: '42', email: 'after@example.test' }, accessToken: 'session-two', apiKey: 'rotated-managed-key' }, secret))
assert.notEqual(scope, studioHistoryOwnerScope({ ...account, user: { id: 43 } }, secret))
const key: StudioSession = { authMode: 'api_key', user: { id: 42 }, apiKey: '42' }
assert.notEqual(scope, studioHistoryOwnerScope(key, secret), 'Account and API-key namespaces must be independent')
assert.equal(studioHistoryOwnerScope(key, secret), studioHistoryOwnerScope({ ...key, user: { id: 'unrelated' } }, secret))
assert.notEqual(studioHistoryOwnerScope(key, secret), studioHistoryOwnerScope({ ...key, apiKey: 'another-key' }, secret))
assert.throws(() => studioHistoryOwnerScope({ authMode: 'login', user: {} }, secret))
assert.throws(() => studioHistoryOwnerScope({ authMode: 'api_key', user: { id: 42 } }, secret))
assert.throws(() => studioHistoryOwnerScope(account, ''))
console.log('History owner scope test passed')
