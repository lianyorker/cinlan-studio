export const LOCAL_HISTORY_CHANGED_EVENT = 'cinlan:local-history-changed'

export function notifyLocalHistoryChanged(ownerScope?: string) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LOCAL_HISTORY_CHANGED_EVENT, { detail: { ownerScope } }))
}
