import assert from 'node:assert/strict'
import { modelCapabilitiesForSlug } from '../lib/model-capabilities'
import { normalizeModels } from '../lib/server/catalog'

const aliases = ['gpt-image-1', 'gpt-image-1.5', 'gpt-image-1-mini', 'gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2-5-flare', 'GPT-IMAGE-2-2026-01-01']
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
console.log('Model capabilities test passed')
