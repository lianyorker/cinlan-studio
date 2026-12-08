import { NextResponse } from 'next/server'
import { creativeCoreConfigured, creativeInProcessWorkerEnabled, creativePlannerConfig } from '@/lib/server/creative/config'
import { scheduleCreativeDrain } from '@/lib/server/creative/worker'
import { getStudioSession } from '@/lib/server/session'
import { manualApiKeyLoginEnabled } from '@/lib/server/studio-config'
import { studioFeatureHealth } from '@/lib/server/creative/provider-credentials'

export async function GET() {
  if (creativeCoreConfigured() && creativeInProcessWorkerEnabled()) scheduleCreativeDrain()
  const session = await getStudioSession()
  const health = await studioFeatureHealth(session)
  const featureStatus = Object.fromEntries((['image', 'text', 'video'] as const).map((capability) => {
    const missing = health.missingGroups[capability]
    // group_id intentionally absent: this endpoint answers pre-auth callers
    // and capability-group internals are deployment detail, not client input
    // (ported back from the production hardening applied 12-03, L21).
    return [capability, {
      configured: health.configured[capability],
      available: health.features[capability],
      degraded: health.degraded,
      ...(missing ? { code: 'STUDIO_GROUP_NOT_FOUND' } : {}),
    }]
  }))
  return NextResponse.json({
    enabled: creativeCoreConfigured(),
    // database/asset_storage intentionally absent - same pre-auth exposure
    // reasoning as group_id above; no frontend consumer ever read them.
    planner_enabled: creativePlannerConfig().enabled,
    features: health.features,
    feature_status: featureStatus,
    api_key_login_enabled: manualApiKeyLoginEnabled(),
  }, { headers: { 'Cache-Control': 'no-store' } })
}
