import { isNoCompatibleAccounts } from './provider-availability'

export function generationFailurePrefix(message: string) {
  const start = message.search(/[\[{]/)
  return (start >= 0 ? message.slice(0, start) : message).trim()
}

export function hasNoCompatibleAccountEvidence(message: string, code = '') {
  return isNoCompatibleAccounts(generationFailurePrefix(message), code)
}

export type GenerationFailureKind = 'policy' | 'promptLength' | 'promptInvalid' | 'size' | 'quality' | 'unknown'

// Presentation only. Never use this to decide retries or mutate provider errors.
export function generationFailureKind(message: string, code = '', details?: unknown): GenerationFailureKind | undefined {
  const evidence: string[] = [code]
  let wrapped = false
  let remaining = 64
  function visit(value: unknown, depth = 0) {
    if (depth > 6 || --remaining < 0) return
    if (typeof value === 'string') { text(value, depth); return }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const item = value as Record<string, unknown>
    // Never inspect input, prompt, request, output or arbitrary metadata.
    // Words in the submitted prompt are not error evidence.
    for (const key of ['error', 'message', 'detail', 'error_message', 'failure_reason', 'code', 'type']) {
      if (item[key] !== undefined) visit(item[key], depth + 1)
    }
    for (const key of ['data', 'result', 'response', 'task']) {
      const nested = item[key] as Record<string, unknown> | undefined
      if (nested && typeof nested === 'object' && (nested.error || /^(failed|error)$/i.test(String(nested.status ?? '')))) visit(nested, depth + 1)
    }
  }
  function text(value: string, depth: number) {
    const trimmed = value.trim()
    const start = trimmed.search(/[\[{]/)
    if (start >= 0) {
      wrapped = true
      evidence.push(trimmed.slice(0, start))
      // Truncated JSON cannot establish a cause. Never regex-search its suffix.
      if (trimmed.length <= 32000) {
        try { visit(JSON.parse(trimmed.slice(start)), depth + 1) } catch { /* incomplete dump */ }
      }
    } else evidence.push(trimmed.slice(0, 4000))
  }
  text(message, 0)
  visit(details)
  const diagnostic = evidence.filter(Boolean).join('\n')
  if (/\bnot\s+(?:rejected|blocked|flagged)|\bno\s+content_policy_violation|未(?:违反|触发)|没有(?:违反|触发)/i.test(diagnostic)) return 'unknown'
  if (/content_policy_violation|nsfw_blocked|moderation_(?:blocked|rejected)|safety_violation|(?:内容安全审核拒绝)|(?:rejected|blocked|flagged).{0,60}(?:safety|moderation|content policy)|(?:violates?|violated).{0,30}(?:content policy|safety policy)|(?:内容审核|安全审核)(?:未通过|不通过|失败)|(?:违反|触发).{0,12}(?:内容政策|安全策略)|因.{0,12}(?:内容政策|安全策略).{0,8}(?:拒绝|拦截)/i.test(diagnostic)) return 'policy'
  if (/prompt_too_long|(?:prompt|提示词).{0,35}(?:too long|maximum length|exceeds|不能超过|超出|过长)|(?:maximum|exceeded).{0,20}(?:prompt length|prompt_length)/i.test(diagnostic)) return 'promptLength'
  if (/invalid_prompt|(?:prompt|提示词).{0,25}(?:is required|must (?:be|not)|cannot be empty|不能为空|格式无效)|invalid (?:value for ["']?)?prompt/i.test(diagnostic)) return 'promptInvalid'
  if (/invalid_(?:image_)?size|invalid (?:image )?size|(?:size|width|height)\s+must\s+be|(?:尺寸|宽度|高度).{0,20}(?:不支持|无效|必须)/i.test(diagnostic)) return 'size'
  if (/invalid_quality|invalid (?:value for ["']?)?quality|quality.{0,20}(?:must be|not supported|unsupported)|(?:质量参数|质量选项).{0,12}(?:不支持|无效)/i.test(diagnostic)) return 'quality'
  if (wrapped || /无明确可重试依据|no (?:clear|explicit) retry|status\s*=\s*failed|bad_response_status_code|^生成失败[。！!]?\s*$|^generation failed[.!]?\s*$|upstream request failed|上游返回.*status_code/i.test(diagnostic)) return 'unknown'
  return undefined
}

const messages = {
  zh: {
    policy: '上游内容审核未通过。请检查并调整提示词或参考图后重新提交；直接重试相同内容可能仍会失败。',
    promptLength: '上游提示提示词过长。请缩短后重新提交；若已很短，请联系管理员检查创作规划生成的提示词。',
    promptInvalid: '上游拒绝了提示词参数。请检查提示词是否为空或格式是否符合模型要求，修改后重新提交。',
    size: '上游不接受当前图片尺寸。请调整尺寸或比例，或切换支持该尺寸的模型后重新提交。',
    quality: '上游不支持当前质量参数。请选择模型支持的质量选项；若仍失败，请联系管理员核对模型参数配置。',
    unknown: '生成失败，上游未提供明确原因。暂时无法判断是否与提示词有关。可稍后重试；若持续失败，请联系管理员查看完整渠道日志。',
  },
  en: {
    policy: 'The upstream content review rejected this request. Review the prompt or reference images before submitting again; retrying unchanged content may fail again.',
    promptLength: 'The upstream service reported that the prompt is too long. Shorten it and submit again. If it is already short, ask an administrator to check the planning-generated prompt.',
    promptInvalid: 'The upstream service rejected the prompt parameter. Check for an empty prompt or an unsupported format, then edit and submit again.',
    size: 'The upstream service does not accept this image size. Adjust the dimensions or aspect ratio, or choose a model that supports them.',
    quality: 'The upstream service does not support this quality parameter. Select a supported quality; if it still fails, ask an administrator to check the model configuration.',
    unknown: 'Generation failed without a specific upstream reason. It is not yet clear whether the prompt is involved. Try again later; if it persists, ask an administrator to check the full channel logs.',
  },
  ja: {
    policy: '上流のコンテンツ審査で拒否されました。プロンプトや参照画像を確認・修正してください。同じ内容では再び失敗する可能性があります。',
    promptLength: '上流からプロンプトが長すぎると通知されました。短くして再送信してください。既に短い場合は、管理者に創作プラン生成後のプロンプト確認を依頼してください。',
    promptInvalid: '上流がプロンプトのパラメータを拒否しました。空欄や非対応の形式でないか確認し、修正して再送信してください。',
    size: '上流がこの画像サイズに対応していません。サイズ・縦横比を変更するか、対応するモデルを選択してください。',
    quality: '上流がこの品質パラメータに対応していません。対応する品質を選択し、解決しない場合は管理者にモデル設定の確認を依頼してください。',
    unknown: '生成に失敗しましたが、上流から具体的な原因が返されていません。プロンプトが原因かは不明です。時間をおいて再試行し、続く場合は管理者に完全なチャネルログの確認を依頼してください。',
  },
  ko: {
    policy: '업스트림 콘텐츠 검토에서 거부되었습니다. 프롬프트나 참조 이미지를 확인하고 수정하세요. 같은 내용으로 재시도하면 다시 실패할 수 있습니다.',
    promptLength: '업스트림에서 프롬프트가 너무 길다고 응답했습니다. 줄인 후 다시 제출하세요. 이미 짧다면 관리자에게 창작 계획으로 생성된 프롬프트 확인을 요청하세요.',
    promptInvalid: '업스트림에서 프롬프트 매개변수를 거부했습니다. 비어 있거나 지원하지 않는 형식인지 확인하고 수정 후 다시 제출하세요.',
    size: '업스트림에서 현재 이미지 크기를 지원하지 않습니다. 크기나 비율을 조정하거나 이를 지원하는 모델을 선택하세요.',
    quality: '업스트림에서 현재 품질 매개변수를 지원하지 않습니다. 지원되는 품질을 선택하고 계속 실패하면 관리자에게 모델 설정 확인을 요청하세요.',
    unknown: '생성에 실패했지만 업스트림에서 구체적인 원인을 제공하지 않았습니다. 프롬프트 때문인지는 아직 알 수 없습니다. 나중에 재시도하고 계속 실패하면 관리자에게 전체 채널 로그 확인을 요청하세요.',
  },
}

/** Local notices pass through; provider dumps and opaque failures never do. */
export function generationFailureMessage(message: string, locale: string, options: { code?: string; details?: unknown; noCompatibleAccounts?: string; groupImageDisabled?: string; fallbackUnknown?: boolean; preserve?: string[] } = {}) {
  const dictionary = messages[locale as keyof typeof messages] ?? messages.en
  if (!message.trim()) return ''
  if (options.preserve?.includes(message) || Object.values(dictionary).includes(message)) return message
  const kind = generationFailureKind(message, options.code, options.details)
  if (options.groupImageDisabled && /image generation is not enabled for this group/i.test(generationFailurePrefix(message))) return options.groupImageDisabled
  if (options.noCompatibleAccounts && hasNoCompatibleAccountEvidence(message, options.code)) return options.noCompatibleAccounts
  return kind ? dictionary[kind] : options.fallbackUnknown ? dictionary.unknown : message
}
