import assert from 'node:assert/strict'
import { modelCapabilitiesForSlug } from '../lib/model-capabilities'
import { preferredModel } from '../lib/model-selection'
import { normalizeModels } from '../lib/server/catalog'

const aliases = ['gpt-image-1', 'gpt-image-1.5', 'gpt-image-1-mini', 'gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2-5-flare', 'gpt-image-2-5-sunburst', 'gpt-image-2.5-sunburst', 'GPT-IMAGE-2-2026-01-01']
for (const slug of aliases) {
  const [model] = normalizeModels({ data: [{ id: slug }] })
  assert.equal(model.type, 'image', slug)
  assert.equal(model.capabilities?.image_edit, true, slug)
  assert.equal(model.capabilities?.max_reference_images, 4, slug)
  assert.equal(model.capabilities?.max_outputs, 4, slug)
  const fields = model.form_config?.fields as Array<{ type: string; options: string[] }>
  assert.deepEqual(fields.find((field) => field.type === 'quality')?.options, ['low', 'medium', 'high'], slug)
  assert.deepEqual(model.capabilities, modelCapabilitiesForSlug(slug, 'image'), 'Catalog and submission must agree')
}
for (const slug of ['dall-e-3', 'custom-image-model', 'not-gpt-image-2', 'gpt-image-invalid']) {
  assert.equal(modelCapabilitiesForSlug(slug, 'image')?.image_edit, false, slug)
}
assert.equal(modelCapabilitiesForSlug('gpt-5.2', 'text'), undefined)
assert.equal(modelCapabilitiesForSlug('grok-imagine-video', 'video'), undefined)
const models = normalizeModels(['gpt-image-2', 'gpt-image-2.5-sunburst', 'gpt-image-2-5-sunburst', 'gpt-4.1-mini'])
assert.equal(preferredModel('image', models, null, true)?.slug, 'gpt-image-2-5-sunburst')
assert.equal(preferredModel('image', models, 'gpt-image-2', true)?.slug, 'gpt-image-2', 'Explicit saved selections must survive')
assert.equal(preferredModel('image', models.slice(0, 2), null, true)?.slug, 'gpt-image-2.5-sunburst', 'Use the actual upstream ID, not a fabricated alias')
assert.equal(preferredModel('image', normalizeModels(['gpt-image-2']), null, true)?.slug, 'gpt-image-2')
assert.equal(preferredModel('image', normalizeModels(['gpt-4.1-mini']), null, true), undefined)
assert.equal(preferredModel('image', models.map((model) => ({ ...model, is_coming_soon: true })), null, true), undefined)
console.log('Model capabilities test passed')
