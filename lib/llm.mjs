/** 把 OpenAI 兼容端点伪装成 coursemap 需要的 ctx.llm，从而直接复用它的 classify/generate。 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from './paths.mjs'

export function createCtx(llm) {
  return {
    get() { return undefined },
    logger: { info() {}, warn() {}, error() {} },
    llm: {
      listProviders() { return [{ id: 'local', models: [{ id: llm.model }] }] },
      stream(options) { return streamChat(llm, options) },
    },
  }
}

function toText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((block) => block && block.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('')
}

async function* streamChat(llm, options) {
  if (!llm || !llm.baseUrl || !llm.model) throw new Error('未配置模型端点：请在设置里填写 baseUrl / model')
  if (!llm.apiKey) throw new Error('未找到 API Key：请填写 llm.apiKey 或确保 ~/.dsh/.credentials.yaml 里有对应密钥')
  const messages = []
  if (options.system) messages.push({ role: 'system', content: String(options.system) })
  for (const message of options.messages || []) messages.push({ role: message.role || 'user', content: toText(message.content) })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('LLM 超时')), 600000)
  if (options.signal) options.signal.addEventListener('abort', () => controller.abort(options.signal.reason), { once: true })
  try {
    const response = await fetch(llm.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + llm.apiKey },
      body: JSON.stringify({ model: llm.model, messages, max_tokens: options.maxTokens || 4096, temperature: 0.3, stream: false }),
      signal: controller.signal,
    })
    const body = await response.text()
    if (!response.ok) throw new Error('LLM HTTP ' + response.status + '：' + body.slice(0, 300))
    let json = null
    try { json = JSON.parse(body) } catch { throw new Error('LLM 返回非 JSON：' + body.slice(0, 200)) }
    const message = (json.choices && json.choices[0] && json.choices[0].message) || {}
    const text = typeof message.content === 'string' ? message.content : toText(message.content)
    try {
      appendFileSync(join(DATA_DIR, 'llm-calls.log'), JSON.stringify({
        at: new Date().toISOString(), model: llm.model, maxTokens: options.maxTokens || 4096,
        finish: json.choices && json.choices[0] && json.choices[0].finish_reason,
        usage: json.usage, contentLen: text.length,
        reasoningLen: typeof message.reasoning_content === 'string' ? message.reasoning_content.length : 0,
      }) + '\n')
    } catch { /* 忽略 */ }
    if (!text) throw new Error('LLM 返回空内容（finish_reason=' + ((json.choices && json.choices[0] && json.choices[0].finish_reason) || '?') + '）')
    yield { type: 'text-delta', text }
  } finally {
    clearTimeout(timer)
  }
}
