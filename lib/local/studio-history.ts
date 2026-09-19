import { notifyLocalHistoryChanged } from './history-events'

export type StudioHistoryType = 'image' | 'video' | 'text'
export type StudioHistoryStatus = 'COMPLETED' | 'FAILED'

export interface StudioHistoryRecord {
  id: string
  type: StudioHistoryType
  source: 'cloud'
  model: string
  prompt: string
  resultUrl?: string
  textResult?: string
  status: StudioHistoryStatus
  error?: string
  createdAt: number
}

export interface OwnedStudioHistoryRecord extends StudioHistoryRecord {
  ownerScope: string
}

const DB_NAME = 'cinlan-studio-history'
const STORE = 'owned-items'
const LEGACY_STORE = 'items'
const MAX_ITEMS = 200

export function isStudioHistoryOwnerScope(value: unknown): value is string {
  return typeof value === 'string' && /^history_v1_[a-f0-9]{64}$/.test(value)
}

function requireOwnerScope(ownerScope: string) {
  if (!isStudioHistoryOwnerScope(ownerScope)) throw new Error('An explicit server-issued history owner scope is required')
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2)
    req.onupgradeneeded = () => {
      // Version 1 has no trustworthy owner. Keep its records sealed off from every account.
      if (!req.result.objectStoreNames.contains(LEGACY_STORE)) req.result.createObjectStore(LEGACY_STORE, { keyPath: 'id' })
      if (!req.result.objectStoreNames.contains(STORE)) {
        const store = req.result.createObjectStore(STORE, { keyPath: ['ownerScope', 'id'] })
        store.createIndex('ownerScope', 'ownerScope')
      }
    }
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close()
      resolve(req.result)
    }
    req.onerror = () => reject(req.error)
  })
}

function transaction<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore, complete: (value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    let result: T
    tx.oncomplete = () => resolve(result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
    run(tx.objectStore(STORE), (value) => { result = value })
  })
}

export async function saveStudioHistory(ownerScope: string, item: StudioHistoryRecord) {
  requireOwnerScope(ownerScope)
  let db: IDBDatabase | undefined
  try {
    db = await openDb()
    await transaction<void>(db, 'readwrite', (store) => {
      // The caller captures the owner at submission; no ambient current-account state is used here.
      store.put({ ...item, ownerScope } satisfies OwnedStudioHistoryRecord)
      const request = store.index('ownerScope').getAll(ownerScope)
      request.onsuccess = () => {
        const owned = request.result as OwnedStudioHistoryRecord[]
        for (const record of owned.sort((a, b) => b.createdAt - a.createdAt).slice(MAX_ITEMS)) store.delete([ownerScope, record.id])
      }
    })
    notifyLocalHistoryChanged(ownerScope)
  } catch {
    // An unavailable browser database must not turn a successful generation into an error.
  } finally { db?.close() }
}

export async function listStudioHistory(ownerScope: string | null, type?: StudioHistoryType): Promise<OwnedStudioHistoryRecord[]> {
  if (!isStudioHistoryOwnerScope(ownerScope)) return []
  let db: IDBDatabase | undefined
  try {
    db = await openDb()
    const all = await transaction<OwnedStudioHistoryRecord[]>(db, 'readonly', (store, complete) => {
      const request = store.index('ownerScope').getAll(ownerScope)
      request.onsuccess = () => complete(request.result)
    })
    return all.filter((item) => item.ownerScope === ownerScope && (!type || item.type === type)).sort((a, b) => b.createdAt - a.createdAt)
  } catch { return [] } finally { db?.close() }
}

export async function deleteStudioHistory(ownerScope: string, id: string) {
  return clearStudioHistory(ownerScope, [id])
}

export async function clearStudioHistory(ownerScope: string, ids?: string[]) {
  requireOwnerScope(ownerScope)
  let db: IDBDatabase | undefined
  try {
    db = await openDb()
    await transaction<void>(db, 'readwrite', (store) => {
      if (ids) {
        for (const id of ids) store.delete([ownerScope, id])
      } else {
        const request = store.index('ownerScope').openKeyCursor(IDBKeyRange.only(ownerScope))
        request.onsuccess = () => {
          const cursor = request.result
          if (!cursor) return
          store.delete(cursor.primaryKey)
          cursor.continue()
        }
      }
    })
    notifyLocalHistoryChanged(ownerScope)
  } finally { db?.close() }
}

export async function countLegacyStudioHistory(): Promise<number> {
  let db: IDBDatabase | undefined
  try {
    db = await openDb()
    return await new Promise<number>((resolve, reject) => {
      const request = db!.transaction(LEGACY_STORE, 'readonly').objectStore(LEGACY_STORE).count()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } catch { return 0 } finally { db?.close() }
}

/** Explicit device-level export only. Legacy records are never assigned to the active account. */
export async function exportLegacyStudioHistory(): Promise<{ version: 1; records: StudioHistoryRecord[] }> {
  const db = await openDb()
  try {
    const records = await new Promise<StudioHistoryRecord[]>((resolve, reject) => {
      const request = db.transaction(LEGACY_STORE, 'readonly').objectStore(LEGACY_STORE).getAll()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    return { version: 1, records }
  } finally { db.close() }
}
