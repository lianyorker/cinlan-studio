import { createHmac } from 'node:crypto'
import type { StudioSession } from './session'
import { CreativeCoreError } from './creative/errors'

/** Stable, opaque browser storage identity; account and API-key histories never share a namespace. */
export function studioHistoryOwnerScope(session: StudioSession, secret = process.env.CINLAN_SESSION_SECRET || process.env.NEXTAUTH_SECRET): string {
  if (!secret) throw new CreativeCoreError(503, 'HISTORY_SCOPE_UNAVAILABLE', 'A stable session secret is required for account history')
  const namespace = session.authMode === 'login' ? 'account' : 'api-key'
  const identity = session.authMode === 'login' ? session.user.id : session.apiKey
  if (identity === undefined || identity === null || String(identity).trim() === '') {
    throw new CreativeCoreError(401, 'AUTH_REQUIRED', 'Studio session has no history identity')
  }
  const digest = createHmac('sha256', secret).update(JSON.stringify(['cinlan-studio-history', 1, namespace, String(identity)])).digest('hex')
  return 'history_v1_' + digest
}
