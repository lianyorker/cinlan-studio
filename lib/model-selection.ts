import type { Model } from './types'
import { isLocalModel } from './local/model'

const DEFAULT_MODELS = {
  image: ['gpt-image-2-5-sunburst', 'gpt-image-2.5-sunburst', 'gpt-image-2'],
  text: ['gpt-4.1-mini'],
  video: ['seedance-2.0'],
} as const

export function preferredModel(tab: keyof typeof DEFAULT_MODELS, models: Model[], savedSlug: string | null, cloudOnly = false) {
  const available = models.filter((model) => model.type === tab && !model.is_coming_soon && (!cloudOnly || !isLocalModel(model)))
  const saved = available.find((model) => model.slug === savedSlug)
  if (saved) return saved
  for (const slug of DEFAULT_MODELS[tab]) {
    const model = available.find((candidate) => candidate.slug === slug)
    if (model) return model
  }
  return available.find((model) => !isLocalModel(model)) ?? available[0]
}
