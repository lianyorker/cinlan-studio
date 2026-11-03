import assert from 'node:assert/strict'
import { normalizeModels, fallbackModels } from '../lib/server/catalog'
import { filterPickerModels } from '../components/model-picker'
import { GET as getModels } from '../app/api/v1/models/route'
import { builtinVideoCapabilities, parseVideoCapabilities, parseVideoCapabilityOverrides, resolveVideoCapabilities, validateVideoGenerationInput, videoFormConfig, VideoCapabilityConfigurationError, VideoCapabilityError, VIDEO_CAPABILITIES_ENV } from '../lib/video-capabilities'

async function main() {
  const noOverrides = { videoOverrides: new Map() }
  const catalog = normalizeModels({ data: Array.from({ length: 37 }, (_, i) => ({ id: 'text-model-' + i, name: 'Writer ' + i, type: 'text', creator: i === 36 ? 'Last Provider' : 'Test Provider' })) }, noOverrides)
  assert.equal(catalog.length, 37, 'Models after the old 12-entry cutoff must remain selectable')
  assert.equal(filterPickerModels(catalog, 'writer 36')[0].slug, 'text-model-36')
  assert.equal(filterPickerModels(catalog, 'TEXT-MODEL-36')[0].slug, 'text-model-36')
  assert.equal(filterPickerModels(catalog, 'last provider')[0].slug, 'text-model-36')
  assert.equal(filterPickerModels(catalog, 'textmodel36')[0].slug, 'text-model-36')
  assert.equal(filterPickerModels(catalog, '   ').length, 37)
  assert.equal(filterPickerModels(catalog, 'absent model').length, 0)
  assert.deepEqual(normalizeModels({ data: [null, 12, {}, { id: {} }, { id: 'one' }, { id: 'one' }] }, noOverrides).map((model) => model.slug), ['one'])
  assert.equal(normalizeModels({ models: ['gpt-4.1', 'gpt-4.1-mini'] }, noOverrides).length, 2)

  const imageMetadata = {
    durations: [6, 10], aspectRatios: ['4:3'], image_input: true, video_input: false,
    max_reference_images: 2, required_fields: ['image_upload'], default_duration: 10,
  }
  const [imageDriven] = normalizeModels({ data: [{ id: 'custom-family', name: 'Image Motion', type: 'video', creator: 'Verified Vendor', video_capabilities: imageMetadata }] }, noOverrides)
  assert.equal(imageDriven.type, 'video')
  assert.equal(imageDriven.name, 'Image Motion')
  assert.equal(imageDriven.creator, 'Verified Vendor')
  assert.equal(imageDriven.video_capabilities?.source, 'metadata')
  assert.deepEqual(imageDriven.video_capabilities?.required_inputs, ['image'])
  assert.deepEqual(imageDriven.form_config, { fields: [
    { type: 'aspect_ratio', options: ['4:3'], default: '4:3' },
    { type: 'duration', options: [6, 10], default: 10 },
    { type: 'image_upload', required: true, max_reference_images: 2 },
  ] })
  const caps = imageDriven.video_capabilities!
  assert.throws(() => validateVideoGenerationInput({}, caps), (error: unknown) => error instanceof VideoCapabilityError && error.code === 'REFERENCE_IMAGE_REQUIRED')
  assert.deepEqual(validateVideoGenerationInput({ duration: '10', seconds: 10, aspectRatio: '4:3', imageUrls: ['https://example.test/a.png', 'https://example.test/b.png'] }, caps), { duration: 10, aspect_ratio: '4:3', imageUrls: ['https://example.test/a.png', 'https://example.test/b.png'] })
  assert.throws(() => validateVideoGenerationInput({ imageUrls: ['a', 'b', 'c'] }, caps), /Too many image/)
  assert.throws(() => validateVideoGenerationInput({ image: 'a', duration: 7 }, caps), /duration/)
  assert.throws(() => validateVideoGenerationInput({ image: 'a', aspectRatio: '16:9' }, caps), /aspect ratio/)
  assert.throws(() => validateVideoGenerationInput({ image: 'a', video: 'b' }, caps), /video input/)

  const [videoDriven] = normalizeModels([{ id: 'custom-edit', output_modalities: ['video'], capabilities: { video: { durations: [3], aspect_ratios: ['1:1'], video_input: true, required_inputs: ['video'] } } }], noOverrides)
  assert.equal(videoDriven.type, 'video')
  assert.equal(videoDriven.video_capabilities?.image_input, false)
  assert.deepEqual(videoDriven.video_capabilities?.required_inputs, ['video'])
  assert.throws(() => validateVideoGenerationInput({}, videoDriven.video_capabilities!), /requires a video/)
  assert.deepEqual(validateVideoGenerationInput({ video_url: 'https://example.test/clip.mp4', seconds: '3' }, videoDriven.video_capabilities!), { duration: 3, imageUrls: [], videoUrl: 'https://example.test/clip.mp4' })
  assert.equal(normalizeModels([{ id: 'video-named-text', type: 'text', video_capabilities: imageMetadata }], noOverrides)[0].type, 'text', 'Explicit upstream type wins over name inference')
  assert.equal(normalizeModels([{ id: 'vision-llm', output_modalities: ['text'], input_modalities: ['image', 'video'] }], noOverrides)[0].type, 'text')
  assert.equal(normalizeModels([{ id: 'flux-1-dev' }], noOverrides)[0].type, 'image')
  assert.equal(normalizeModels([{ id: 'unclassified-custom', capabilities: { durations: [7], image_input: true } }], noOverrides)[0].type, 'video')
  assert.equal(normalizeModels([{ id: 'gpt-image-2', form_config: { fields: [{ type: 'image_upload' }, { type: 'aspect_ratio', options: ['1:1'] }] } }], noOverrides)[0].type, 'image')

  const imageWithEmptyConfig = normalizeModels([{ id: 'gpt-image-2', form_config: { fields: [] } }], noOverrides)[0]
  assert.deepEqual(imageWithEmptyConfig.form_config, { fields: [{ type: 'quality', options: ['low', 'medium', 'high'], default: 'high' }] })
  const imageWithMissingConfig = normalizeModels([{ id: 'gpt-image-2', form_config: {} }], noOverrides)[0]
  assert.deepEqual(imageWithMissingConfig.form_config, { fields: [{ type: 'quality', options: ['low', 'medium', 'high'], default: 'high' }] })
  const imageWithProviderQuality = normalizeModels([{ id: 'gpt-image-2-5-flare', form_config: { source: 'provider', fields: [
    { type: 'quality', options: ['standard'] },
    { type: 'image_upload', required: true },
  ] } }], noOverrides)[0]
  assert.deepEqual(imageWithProviderQuality.form_config, { source: 'provider', fields: [
    { type: 'quality', options: ['standard'], default: 'standard' },
    { type: 'image_upload', required: true },
  ] })
  assert.deepEqual(imageWithProviderQuality.capabilities?.qualities, ['standard'], 'UI and submission must share the provider quality enum')
  const textWithEmptyConfig = normalizeModels([{ id: 'gpt-5.2', form_config: { fields: [] } }], noOverrides)[0]
  assert.deepEqual(textWithEmptyConfig.form_config, { fields: [{ type: 'reasoning_effort', options: ['low', 'medium', 'high', 'xhigh'], default: 'xhigh' }] })
  const textWithProviderReasoning = normalizeModels([{ id: 'gpt-5.2', form_config: { fields: [{ type: 'reasoning_effort', options: ['medium'] }] } }], noOverrides)[0]
  assert.deepEqual(textWithProviderReasoning.form_config, { fields: [{ type: 'reasoning_effort', options: ['medium'], default: 'medium' }] })
  const customImageQuality = normalizeModels([{ id: 'custom-image', type: 'image', form_config: { fields: [{ type: 'quality', options: ['standard'], default: 'standard' }] } }], noOverrides)[0]
  assert.deepEqual(customImageQuality.form_config, { fields: [{ type: 'quality', options: ['standard'], default: 'standard' }] })
  assert.deepEqual(customImageQuality.capabilities?.qualities, ['standard'])
  assert.throws(() => parseVideoCapabilityOverrides('{"model":{"image_input":true,"duratons":[8]}}'), VideoCapabilityConfigurationError)

  const fromFields = normalizeModels([{ id: 'specific-video', form_config: { fields: [
    { type: 'duration', options: [9], default: 9 },
    { type: 'aspect_ratio', options: ['21:9'] },
    { type: 'image_upload', required: true, max_files: 1 },
  ] } }], noOverrides)[0]
  assert.deepEqual(fromFields.video_capabilities?.durations, [9])
  assert.deepEqual(fromFields.video_capabilities?.required_inputs, ['image'])
  const invalidMetadata = normalizeModels([{ id: 'sora-2', video_capabilities: { durations: ['not-a-number'], image_input: true } }], noOverrides)[0]
  assert.equal(invalidMetadata.video_capabilities?.image_input, false, 'Malformed metadata must not broaden into builtin permissions')
  assert.deepEqual(invalidMetadata.form_config, { fields: [] })

  for (const slug of ['sora-2', 'sora-2-pro', 'sora-2-2025-10-06', 'sora-2-pro-2025-10-06', 'sora-2-2025-12-08']) {
    const capability = builtinVideoCapabilities(slug)
    assert.deepEqual(capability.durations, [4, 8, 12], slug)
    assert.deepEqual(capability.aspect_ratios, ['9:16', '16:9'], slug)
    assert.equal(capability.image_input, true, slug)
    assert.equal(capability.video_input, false, slug)
    assert.equal(capability.max_reference_images, 1, slug)
    for (const duration of capability.durations) {
      validateVideoGenerationInput({ duration, image_url: 'https://example.test/frame.png' }, capability)
      validateVideoGenerationInput({ duration }, capability)
    }
    assert.throws(() => validateVideoGenerationInput({ duration: 5 }, capability), /duration/, slug)
    assert.throws(() => validateVideoGenerationInput({ video_url: 'https://example.test/video.mp4' }, capability), /video input/, slug)
    assert.throws(() => validateVideoGenerationInput({ imageUrls: ['one', 'two'] }, capability), /Too many/, slug)
  }
  const grok = builtinVideoCapabilities('grok-imagine-video')
  assert.deepEqual(grok.durations, Array.from({ length: 15 }, (_, i) => i + 1))
  assert.deepEqual(grok.aspect_ratios, ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'])
  assert.equal(grok.default_duration, 8)
  for (const duration of grok.durations) {
    validateVideoGenerationInput({ duration }, grok)
    validateVideoGenerationInput({ duration, imageUrl: 'https://example.test/image.jpg' }, grok)
    validateVideoGenerationInput({ duration, videoUrl: 'https://example.test/clip.mp4' }, grok)
  }
  assert.throws(() => validateVideoGenerationInput({ duration: 16 }, grok), /duration/)
  assert.throws(() => validateVideoGenerationInput({ image: 'a', video: 'b' }, grok), /either an image or a video/)
  for (const input of [{ duration: 4, seconds: 8 }, { aspectRatio: '1:1', aspect_ratio: '16:9' }, { image: 'a', image_url: 'b' }, { video: ['a', 'b'] }, { duration: NaN }, { duration: true }, { video: {} }]) {
    assert.throws(() => validateVideoGenerationInput(input, grok), VideoCapabilityError)
  }

  for (const slug of ['mystery-video', 'mock-video-one', 'sora-2-unverified-suffix', 'grok-imagine-video-new']) {
    const capability = resolveVideoCapabilities(slug)
    assert.deepEqual(videoFormConfig(capability), { fields: [] }, slug)
    assert.deepEqual(validateVideoGenerationInput({}, capability), { imageUrls: [] })
    for (const input of [{ duration: 8 }, { aspectRatio: '16:9' }, { imageUrl: 'a' }, { videoUrl: 'a' }]) assert.throws(() => validateVideoGenerationInput(input, capability), VideoCapabilityError, slug)
  }

  const override = parseVideoCapabilityOverrides(JSON.stringify({ 'SORA-2': { durations: [6], aspectRatios: ['1:1'], image_input: false, video_input: true, required_inputs: ['video'] }, 'custom-family': imageMetadata }))
  const overridden = normalizeModels([{ id: 'sora-2', video_capabilities: imageMetadata }], { videoOverrides: override })[0]
  assert.deepEqual(overridden.video_capabilities?.durations, [6])
  assert.equal(overridden.video_capabilities?.image_input, false)
  assert.equal(overridden.video_capabilities?.source, 'configured')
  assert.equal(normalizeModels([{ id: 'custom-family' }], { videoOverrides: override })[0].type, 'video')
  assert.deepEqual(resolveVideoCapabilities('sora-2', { verified: { durations: [2] }, metadata: imageMetadata }).durations, [2])
  assert.deepEqual(resolveVideoCapabilities('sora-2', { configured: { durations: [9] }, verified: { durations: [2] }, metadata: imageMetadata }).durations, [9])
  for (const raw of ['bad json', 'null', '[]', '{"a":null}', '{"a":{"durations":[0]}}', '{"a":{"durations":[4.5]}}', '{"a":{"aspectRatios":["auto"]}}', '{"a":{"image_input":"true"}}', '{"a":{"image_input":false,"max_reference_images":1}}', '{"a":{"image_input":true,"required_inputs":["video"]}}', '{"a":{"durations":[4],"default_duration":8}}', '{" A ":{"durations":[]},"a":{"durations":[]}}']) {
    assert.throws(() => parseVideoCapabilityOverrides(raw), VideoCapabilityConfigurationError, raw)
  }
  assert.deepEqual(parseVideoCapabilities({ durations: [4, 4, 8], aspectRatios: ['1:1', '1:1'] }).durations, [4, 8])
  const previous = process.env[VIDEO_CAPABILITIES_ENV]
  try {
    process.env[VIDEO_CAPABILITIES_ENV] = 'broken'
    assert.throws(() => normalizeModels([{ id: 'sora-2' }]), VideoCapabilityConfigurationError)
    assert.throws(() => fallbackModels(), VideoCapabilityConfigurationError)
    const response = await getModels()
    assert.equal(response.status, 500)
    const error = await response.json()
    assert.equal(error.error.code, 'INVALID_VIDEO_CAPABILITIES_CONFIG')
    assert.deepEqual(error.models, [])
  } finally { if (previous === undefined) delete process.env[VIDEO_CAPABILITIES_ENV]; else process.env[VIDEO_CAPABILITIES_ENV] = previous }
  console.log('Catalog and video capability tests passed: full search, metadata, precedence, validation, known-model matrix, and fail-closed unknown models')
}
void main()
