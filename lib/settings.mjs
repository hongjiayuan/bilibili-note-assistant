/** 设置读写 + 从本地 DSH 配置里自动发现模型凭据（DSH 不启动也能用，只读它的配置文件）。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DATA_DIR, DEFAULT_WORKSPACE, DSH_CREDENTIALS, DSH_PROFILE_PATCH, SETTINGS_FILE } from './paths.mjs'

export const DEFAULT_SETTINGS = {
  port: 3099,
  concurrency: 2,
  maxTokens: 8192,
  asrModel: 'qwen3.5-omni-flash',
  ffmpeg: null,
  whisperModel: null,
  visionModel: 'deepseek-chat',
  visionBaseUrl: 'https://api.deepseek.com',
  visionApiKey: null,
  videoMaxHeight: 720,
  workspaceDir: DEFAULT_WORKSPACE,
  outputDir: null,
  sourceDir: null,
  llm: { baseUrl: null, model: null, apiKey: null },
}

function readText(file) {
  try { return readFileSync(file, 'utf8') } catch { return '' }
}

/** 找出文本模型的端点/模型名/Key：先看环境变量，再看 DSH 的本地配置（如果装了 DSH 的话）。 */
export function discoverLlm() {
  const found = {
    baseUrl: process.env.LLM_BASE_URL || process.env.OPENAI_BASE_URL || null,
    model: process.env.LLM_MODEL || null,
    apiKey: process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || null,
  }
  const yaml = readText(DSH_PROFILE_PATCH)
  const base = yaml.match(/baseURL:\s*(\S+)/)
  if (!found.baseUrl && base) found.baseUrl = base[1].replace(/["']/g, '')
  const agent = yaml.match(/agent-default-model[\s\S]{0,200}?model:\s*(\S+)/)
  const anyModel = yaml.match(/^\s*-\s*id:\s*(\S+)$/m)
  if (!found.model) found.model = (agent && agent[1]) || (anyModel && anyModel[1]) || null
  const envName = (yaml.match(/apiKeyEnv:\s*(\S+)/) || [])[1]
  const creds = readText(DSH_CREDENTIALS)
  if (!found.apiKey && envName) {
    const key = creds.match(new RegExp('^\\s*' + envName + ':\\s*(.+)$', 'm'))
    if (key) found.apiKey = key[1].trim().replace(/^["']|["']$/g, '')
  }
  if (!found.apiKey) {
    const anyKey = creds.match(/^\s*(?:HJY_API_KEY|DEEPSEEK_API_KEY|OPENAI_API_KEY):\s*(.+)$/m)
    if (anyKey) found.apiKey = anyKey[1].trim().replace(/^["']|["']$/g, '')
  }
  return found
}

export function resolveSettings(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) }
  const llm = { ...DEFAULT_SETTINGS.llm, ...((raw && raw.llm) || {}) }
  const discovered = discoverLlm()
  merged.llm = {
    baseUrl: llm.baseUrl || discovered.baseUrl,
    model: llm.model || discovered.model,
    apiKey: llm.apiKey || discovered.apiKey,
  }
  merged.port = Number(merged.port) || 3099
  merged.concurrency = clamp(Number(merged.concurrency) || 2, 1, 4)
  merged.maxTokens = clamp(Number(merged.maxTokens) || 8192, 256, 16000)
  merged.asrModel = String(merged.asrModel || 'qwen3.5-omni-flash')
  merged.ffmpeg = merged.ffmpeg ? String(merged.ffmpeg) : null
  merged.whisperModel = merged.whisperModel ? String(merged.whisperModel) : null
  merged.visionModel = String(merged.visionModel || 'deepseek-chat')
  merged.visionBaseUrl = String(merged.visionBaseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com')
  if (!merged.visionApiKey && process.env.DEEPSEEK_API_KEY) merged.visionApiKey = process.env.DEEPSEEK_API_KEY
  if (!merged.visionApiKey) {
    const creds = readText(DSH_CREDENTIALS)
    const key = creds.match(/^\s*DEEPSEEK_API_KEY:\s*(.+)$/m)
    merged.visionApiKey = key ? key[1].trim().replace(/^["']|["']$/g, '') : null
  }
  merged.videoMaxHeight = clamp(Number(merged.videoMaxHeight) || 720, 360, 1080)
  merged.workspaceDir = String(merged.workspaceDir || DEFAULT_WORKSPACE)
  merged.outputDir = String(merged.outputDir || join(merged.workspaceDir, '课程知识地图'))
  merged.sourceDir = String(merged.sourceDir || join(homedir(), '课程知识地图'))
  merged.manualsDir = String(merged.manualsDir || join(DATA_DIR, 'manuals'))
  merged.dshStateFile = join(merged.outputDir, '.state', 'app-state.json')
  return merged
}

function clamp(value, min, max) { return Math.min(max, Math.max(min, Math.round(value))) }

export function loadSettings() {
  let raw = null
  try { raw = JSON.parse(readText(SETTINGS_FILE)) } catch { raw = null }
  return resolveSettings(raw)
}

export function saveSettings(settings) {
  mkdirSync(DATA_DIR, { recursive: true })
  const plain = {
    port: settings.port,
    concurrency: settings.concurrency,
    maxTokens: settings.maxTokens,
    asrModel: settings.asrModel,
    ffmpeg: settings.ffmpeg,
    whisperModel: settings.whisperModel,
    visionModel: settings.visionModel,
    visionBaseUrl: settings.visionBaseUrl,
    videoMaxHeight: settings.videoMaxHeight,
    workspaceDir: settings.workspaceDir,
    outputDir: settings.outputDir,
    sourceDir: settings.sourceDir,
    llm: { baseUrl: settings.llm.baseUrl, model: settings.llm.model, apiKey: null },
  }
  writeFileSync(SETTINGS_FILE, JSON.stringify(plain, null, 2), 'utf8')
}

export function settingsFileExists() { return existsSync(SETTINGS_FILE) }
