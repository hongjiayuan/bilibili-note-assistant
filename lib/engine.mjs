/** 扫描引擎：输入标题 → 扫描 → 生成图文笔记；进度/结果通过 SSE 推送。 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DATA_DIR, LOG_FILE, STATE_FILE } from './paths.mjs'
import { listManuals, removeNote as removeNoteFiles, scanTitle, subjectNames } from './pipeline.mjs'

const STEP_NAMES = ['classify', 'fetch', 'frames', 'summarize', 'write']

export function createEngine({ settings, log, emit }) {
  mkdirSync(DATA_DIR, { recursive: true })
  const state = loadState()

  function loadState() {
    const base = {
      processed: {},
      running: null,
      lastJob: null,
      lastError: '',
      counters: { notes: 0, nonCourse: 0, failures: 0 },
      startedAt: Date.now(),
    }
    try {
      const saved = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
      return { ...base, ...saved, counters: { ...base.counters, ...(saved.counters || {}) } }
    } catch { return base }
  }

  let saveTimer = null
  function save(immediate) {
    if (saveTimer) clearTimeout(saveTimer)
    const write = () => {
      try {
        writeFileSync(STATE_FILE, JSON.stringify({
          processed: state.processed,
          counters: state.counters,
          lastError: state.lastError,
        }, null, 2), 'utf8')
      } catch (error) { log('warn', '保存状态失败：' + error.message) }
    }
    if (immediate) write()
    else saveTimer = setTimeout(write, 800)
  }

  function noteKey(subject, heading) { return subject + '::' + heading }

  function newJob(title, origin) {
    return {
      title,
      origin,
      startedAt: Date.now(),
      finishedAt: 0,
      status: 'running',
      result: '',
      error: '',
      steps: STEP_NAMES.map((name) => ({ name, status: 'waiting', detail: '' })),
    }
  }

  function setStep(job, name, status, detail) {
    const step = job.steps.find((item) => item.name === name)
    if (!step) return
    step.status = status
    step.detail = detail || ''
    emit()
  }

  async function runScan(title, origin) {
    const job = newJob(title, origin)
    state.running = job
    emit()
    try {
      const result = await scanTitle({
        settings,
        title,
        onStep: (name, status, detail) => setStep(job, name, status, detail),
      })
      job.finishedAt = Date.now()
      if (result.kind === 'non-course') {
        job.status = 'skipped'
        job.result = result.reason || '非课程内容'
        state.counters.nonCourse += 1
        log('info', '跳过非课程内容：' + title)
      } else {
        job.status = 'done'
        job.result = '学科 ' + result.subject
        state.counters.notes += 1
        const key = noteKey(result.subject, result.heading)
        state.processed[key] = {
          subject: result.subject,
          heading: result.heading,
          at: Date.now(),
          source: 'app',
          keywords: result.keywords || [],
          files: result.files,
          meta: result.meta || null,
          body: result.body || '',
        }
        // 同一个 BVID 用别的标题生成过笔记，自动移除旧的那条
        const bvid = result.meta && result.meta.bvid
        if (bvid) {
          for (const [oldKey, record] of Object.entries(state.processed)) {
            if (oldKey === key) continue
            if (record && record.meta && record.meta.bvid === bvid) {
              try { removeNoteFiles(settings, record) } catch { /* 忽略 */ }
              delete state.processed[oldKey]
              log('info', '已移除同一视频的旧笔记：' + record.heading)
            }
          }
        }
        state.lastError = ''
        log('info', '已生成笔记：' + result.subject + ' / ' + result.heading)
      }
      save(true)
    } catch (error) {
      job.status = 'failed'
      job.error = String((error && error.message) || error)
      job.finishedAt = Date.now()
      state.lastError = '生成失败：' + job.error
      state.counters.failures += 1
      log('error', '生成失败：' + title + ' — ' + job.error)
      save(true)
    } finally {
      state.running = null
      state.lastJob = { ...job, steps: job.steps.map((step) => ({ ...step })) }
      emit()
    }
    return job
  }

  /** 手动扫描（不等待）：立刻返回，进度/结果走 SSE。 */
  function startScan(title) {
    if (state.running) throw new Error('已有任务在跑，请稍候')
    const text = String(title || '').trim()
    if (!text) throw new Error('标题不能为空')
    void runScan(text, 'manual')
    return { started: true, title: text }
  }

  /** 删除一篇笔记：删文件、移出学科手册、重写学习手册与课程总览。 */
  function removeNote(key) {
    const k = String(key || '')
    const record = state.processed[k]
    if (!record) throw new Error('找不到这条笔记（可能已被删除）')
    const result = removeNoteFiles(settings, record)
    delete state.processed[k]
    log('info', '已删除笔记：' + record.subject + ' / ' + record.heading)
    save(true)
    emit()
    return result
  }

  function snapshot() {
    const manuals = listManuals()
    const processed = Object.values(state.processed).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 30)
    return {
      app: { version: '1.0.0', startedAt: state.startedAt, now: Date.now() },
      settings: {
        hasKey: !!settings.llm.apiKey,
        model: settings.llm.model || '（未配置）',
        visionModel: settings.visionModel || '',
        workspaceDir: settings.workspaceDir,
        outputDir: settings.outputDir,
      },
      lastError: state.lastError,
      counters: state.counters,
      running: state.running,
      lastJob: state.lastJob,
      subjects: subjectNames(),
      manuals: manuals.map((item) => ({ subject: item.subject, videos: item.sections.length })),
      notes: processed.map((item) => ({
        key: noteKey(item.subject, item.heading),
        subject: item.subject,
        heading: item.heading,
        at: item.at || 0,
        source: item.source || 'app',
        keywords: item.keywords || [],
        files: item.files || null,
        meta: item.meta || null,
        body: (item.body || '').slice(0, 1200),
      })),
      logs: readLogTail(40),
    }
  }

  function readLogTail(count) {
    try {
      const text = readFileSync(LOG_FILE, 'utf8')
      const lines = text.split(/\r?\n/).filter(Boolean)
      return lines.slice(-count)
    } catch { return [] }
  }

  return {
    start: () => { log('info', '引擎就绪（仅标题搜索模式）') },
    startScan, removeNote, snapshot,
    get state() { return state },
    dispose() { save(true) },
  }
}
