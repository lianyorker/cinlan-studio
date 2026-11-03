import assert from 'node:assert/strict'
import { Sub2ApiError } from '../lib/server/sub2api'
import { CreativeCoreError, noCompatibleAccounts } from '../lib/server/creative/errors'
import { providerCredentialRejected } from '../lib/server/creative/provider-credentials'
import { creativeErrorResponse } from '../lib/server/creative/http'
import { shouldRetryCreativeError } from '../lib/server/creative/worker'
import { studioGroupFor } from '../lib/server/studio-config'

async function main() {
  for (const error of [
    new Sub2ApiError(503, 'No available compatible accounts'),
    new Sub2ApiError(403, 'No available OpenAI accounts supporting model flare'),
    new Sub2ApiError(502, 'pool=0'),
    new Sub2ApiError(401, 'Scheduler unavailable', 'NO_COMPATIBLE_ACCOUNTS'),
    new CreativeCoreError(502, 'PROVIDER_TASK_FAILED', 'No available compatible accounts'),
  ]) {
    assert.equal(noCompatibleAccounts(error), true)
    assert.equal(providerCredentialRejected(error), false, 'Pool availability must not rotate managed credentials')
    assert.equal(shouldRetryCreativeError(error), false, 'Do not blindly resubmit known pool failures')
    const response = creativeErrorResponse(error)
    assert.equal(response.status, error.status)
    assert.deepEqual(await response.json(), { code: 'NO_COMPATIBLE_ACCOUNTS', message: error.message })
  }
  assert.equal(noCompatibleAccounts(new Sub2ApiError(503, 'pool=01')), false)
  assert.equal(noCompatibleAccounts(new Sub2ApiError(503, 'pool=10')), false)
  assert.equal(providerCredentialRejected(new Sub2ApiError(401, 'Invalid API key')), true)
  const accepted = new Sub2ApiError(403, 'accepted task auth error')
  accepted.retryable = false
  assert.equal(providerCredentialRejected(accepted), false, 'An accepted request cannot be duplicated by credential rotation')
  const priorMap = process.env.SUB2API_STUDIO_MODEL_GROUP_MAP
  const priorGroup = process.env.SUB2API_STUDIO_IMAGE_GROUP_ID
  try {
    process.env.SUB2API_STUDIO_IMAGE_GROUP_ID = '22'
    process.env.SUB2API_STUDIO_MODEL_GROUP_MAP = JSON.stringify({ 'gpt-image-2-5-flare': 23, 'gpt-image-2-5-sunburst': 24 })
    assert.equal(studioGroupFor('image', 'gpt-image-2-5-flare'), 23)
    assert.equal(studioGroupFor('image', 'gpt-image-2-5-sunburst'), 24)
    assert.equal(studioGroupFor('image', 'other-model'), 22)
  } finally {
    if (priorMap === undefined) delete process.env.SUB2API_STUDIO_MODEL_GROUP_MAP; else process.env.SUB2API_STUDIO_MODEL_GROUP_MAP = priorMap
    if (priorGroup === undefined) delete process.env.SUB2API_STUDIO_IMAGE_GROUP_ID; else process.env.SUB2API_STUDIO_IMAGE_GROUP_ID = priorGroup
  }
  console.log('Provider credential error test passed: scheduling availability, no rotation, terminal guard, exact model group routing')
}
void main()
