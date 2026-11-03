/** Configuration can be valid while the upstream scheduler has no eligible account. */
export function isNoCompatibleAccounts(message: string, code?: string) {
  return code?.toUpperCase() === 'NO_COMPATIBLE_ACCOUNTS'
    || /no available compatible accounts|no available OpenAI accounts supporting model|\bpool\s*=\s*0\b/i.test(message)
}
