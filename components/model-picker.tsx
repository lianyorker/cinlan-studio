'use client'

import { useEffect, useMemo, useState } from 'react'
import { useI18n } from '@/lib/i18n'
import { creditRate } from '@/lib/catalog'
import { isLocalModel } from '@/lib/local/model'
import { useStudio } from '@/lib/studio'
import { ModelThumb } from './model-visual'
import type { Model } from '@/lib/types'

/** Search names, exact provider IDs, and creators across the full supplied catalog. */
export function filterPickerModels(models: Model[], query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return models
  return models.filter((model) => {
    const haystack = [model.name, model.slug, model.creator].join(' ').toLocaleLowerCase()
    const compact = haystack.replace(/[\s_-]+/g, '')
    return terms.every((term) => haystack.includes(term) || compact.includes(term.replace(/[\s_-]+/g, '')))
  })
}

export function ModelPicker({
  open,
  models,
  current,
  onPick,
  onClose,
}: {
  open: boolean
  models: Model[]
  current: string
  onPick: (m: Model) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const { localState } = useStudio()
  const [query, setQuery] = useState('')
  useEffect(() => { if (open) setQuery('') }, [open])
  const filtered = useMemo(() => filterPickerModels(models, query), [models, query])
  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4">
      <div className="absolute inset-0 bg-neutral-900/40 dark:bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-3xl max-h-[80vh] overflow-y-auto rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 shadow-2xl fade-up">
        <h2 className="mb-4 text-base font-bold tracking-tight">{t.modelPicker.title}</h2>
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.hub.search} aria-label={t.hub.search} className="mb-4 w-full rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2.5 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-500" />
        {filtered.length === 0 && <p role="status" className="py-8 text-center text-sm text-neutral-500">{t.hub.empty}</p>}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {filtered.map((m) => {
            const soon = m.is_coming_soon
            const r = creditRate(m)
            const active = m.slug === current
            const local = isLocalModel(m)
            const localReady = localState.status === 'ready'
            const localHint =
              localState.status === 'checking'
                ? t.local.checking
                : localReady
                  ? t.local.ready
                  : t.local.setupNeeded
            return (
              <button
                key={m.slug}
                disabled={soon}
                onClick={() => {
                  onPick(m)
                  onClose()
                }}
                className={`text-left rounded-xl border overflow-hidden transition disabled:opacity-50 ${
                  active
                    ? 'border-neutral-900 dark:border-white ring-1 ring-neutral-900 dark:ring-white'
                    : 'border-neutral-200 dark:border-neutral-800 hover:border-neutral-300 dark:hover:border-neutral-700'
                }`}
              >
                <div className="relative">
                  <ModelThumb model={m} className="aspect-[4/3]" />
                  {local && (
                    <span className="absolute top-2 right-2 rounded-md bg-neutral-900/85 dark:bg-white/90 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-white dark:text-neutral-900 shadow-sm backdrop-blur">
                      {t.local.badge}
                    </span>
                  )}
                </div>
                <div className="p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-sm font-semibold truncate">{m.name}</span>
                    {local ? (
                      <span className="shrink-0 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        {t.local.free}
                      </span>
                    ) : r != null && (
                      <span className="shrink-0 text-[11px] font-mono text-neutral-400">
                        {r.perSecond ? `${r.rate}/s` : `${r.rate}cr`}
                      </span>
                    )}
                  </div>
                  {local ? (
                    <div
                      className={`mt-0.5 flex items-center gap-1.5 text-xs font-medium ${
                        localReady
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-current" />
                      <span className="truncate">{localHint}</span>
                    </div>
                  ) : (
                    <div className="text-xs text-neutral-400 truncate">
                      {t.hub.by} {m.creator}
                    </div>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
