import { Sub2ApiError } from '../sub2api'
import { isNoCompatibleAccounts } from '@/lib/provider-availability'

/** Scheduling availability is separate from group configuration or key validity. */
export function noCompatibleAccounts(error: unknown) {
  if (!(error instanceof Sub2ApiError || error instanceof CreativeCoreError)) return false
  return isNoCompatibleAccounts(error.message, error.code)
}

export class CreativeCoreError extends Error {
  status: number
  code: string
  details?: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'CreativeCoreError'
    this.status = status
    this.code = code
    this.details = details
  }
}
