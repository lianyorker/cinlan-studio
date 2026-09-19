import { CreativeCoreError } from './errors'

export function creativeListQuery(url: URL) {
  const rawType = url.searchParams.get('type') || 'all'
  if (!['image', 'video', 'all', 'trending'].includes(rawType)) throw new CreativeCoreError(400, 'INVALID_HISTORY_TYPE', 'History type must be image, video, or all')
  const type = rawType === 'trending' ? 'all' : rawType as 'image' | 'video' | 'all'
  const model = url.searchParams.get('model')?.trim() || undefined
  if (model && model.length > 200) throw new CreativeCoreError(400, 'INVALID_MODEL', 'Model exceeds the supported length')
  const page = Number(url.searchParams.get('page') || 1)
  const pageSize = Number(url.searchParams.get('pageSize') || 24)
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1) throw new CreativeCoreError(400, 'INVALID_PAGINATION', 'Page and page size must be positive integers')
  return { type, model, page, pageSize: Math.min(100, pageSize), active: url.searchParams.get('active') === '1' }
}
