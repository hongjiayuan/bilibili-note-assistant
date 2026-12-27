/** 任务队列引擎：按 B 站链接加入队列，可并行执行，可取消正在跑的任务、删除排队任务。 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DATA_DIR, LOG_FILE, STATE_FILE } from './paths.mjs'
import { listManuals, removeNote as removeNoteFiles, scanVideo, subjectNames } from './pipeline.mjs'

const STEP_NAMES = ['resolve', 'classify', 'fetch', 'frames', 'summarize', 'write']
let seq = 0

export function createEngine({ settings, log, emit }) {
  mkdirSync(DATA_DIR, { recursive: true })
  const state = loadState()
  const jobs = []
  const active = new Map()

  function loadState() {
    const base = { processed: {}, lastError: '', counters: { notes: 0, nonCourse: 0, failures: 0 }, startedAt: Date.now() }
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
        writeFileSync(STATE_FILE, JSON.stringify({ processed: state.processed, counters: state.counters, lastError: state.lastError }, null, 2), 'utf8')
      } catch (error) { log('warn', '保存状态失败：' + error.message) }
    }
    if (immediate) write()
    else saveTimer = setTimeout(write, 800)
  }

  function noteKey(subject, heading) { return subject + '::' + heading }

  function concurrency() { return Math.max(1, Math.min(4, Number(settings.concurrency) || 2)) }

  function newJob(input) {
    seq += 1
    return {
      id: 'j' + Date.now().toString(36) + '-' + seq,
      link: String(input.link || '').trim(),
      isCollection: !!input.isCollection,
      partTitle: String(input.partTitle || '').trim(),
      title: String(input.partTitle || input.link || '').slice(0, 120),
      subject: '',
      status: 'queued',
      steps: STEP_NAMES.map((name) => ({ name, status: 'waiting', detail: '' })),
      createdAt: Date.now(), startedAt: 0, finishedAt: 0,
      error: '', result: '',
    }
  }

  function setStep(job, name, status, detail) {
    const step = job.steps.find((item) => item.name === name)
    if (!step) return
    step.status = status
    step.detail = detail || ''
    emit()
  }

  function snapshotJob(job) {
    return { ...job, steps: job.steps.map((step) => ({ ...step })) }
  }

  /** 加入队列（不等待）：立刻返回任务 id，进度/结果走 SSE。 */
  function enqueue(input) {
    const data = input || {}
    const link = String(data.link || '').trim()
    if (!link) throw new Error('请粘贴 B 站视频链接或 BV 号')
    if (data.isCollection && !String(data.partTitle || '').trim()) throw new Error('勾选了「这是合集」时，请填上要生成的分P / 这一集标题')
    const job = newJob(data)
    jobs.push(job)
    emit()
    schedule()
    return { id: job.id }
  }

  function schedule() {
    const limit = concurrency()
    while (active.size < limit) {
      const next = jobs.find((job) => job.status === 'queued')
      if (!next) break
      void runJob(next)
    }
  }

  async function runJob(job) {
    job._canceled = false
    job.status = 'running'
    job.startedAt = Date.now()
    job.finishedAt = 0
    active.set(job.id, job)
    emit()
    try {
      const result = await scanVideo({
        settings,
        link: job.link,
        isCollection: job.isCollection,
        partTitle: job.partTitle,
        onTarget: (target) => { job.title = target.heading || job.title; emit() },
        onStep: (name, status, detail) => {
          if (job._canceled) { const error = new Error('已取消'); error.canceled = true; throw error }
          setStep(job, name, status, detail)
        },
        isCanceled: () => job._canceled === true,
      })
      job.finishedAt = Date.now()
      if (result.kind === 'non-course') {
        job.status = 'skipped'
        job.result = result.reason || '非课程内容'
        state.counters.nonCourse += 1
        log('info', '跳过非课程内容：' + (result.title || job.title))
      } else {
        job.status = 'done'
        job.subject = result.subject
        job.title = result.heading
        job.result = '学科 ' + result.subject + ' · ' + result.heading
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
        // 同一 BVID（同一个分P）用别的标题生成过笔记 → 自动移除旧的那条；同 BVID 不同分P 各自保留
        const meta = result.meta || {}
        if (meta.bvid) {
          for (const [oldKey, record] of Object.entries(state.processed)) {
            if (oldKey === key) continue
            const m = record && record.meta
            if (!m || m.bvid !== meta.bvid) continue
            if (m.cid && meta.cid && String(m.cid) !== String(meta.cid)) continue
            try { removeNoteFiles(settings, record) } catch { /* 忽略 */ }
            delete state.processed[oldKey]
            log('info', '已移除同一视频的旧笔记：' + record.heading)
          }
        }
        state.lastError = ''
        log('info', '已生成笔记：' + result.subject + ' / ' + result.heading)
      }
      save(true)
    } catch (error) {
      job.finishedAt = Date.now()
      if ((error && error.canceled) || job._canceled) {
        job.status = 'canceled'
        job.result = '已取消'
        log('info', '已取消任务：' + job.title)
      } else {
        job.status = 'failed'
        job.error = String((error && error.message) || error)
        state.lastError = '生成失败：' + job.error
        state.counters.failures += 1
        log('error', '生成失败：' + job.title + ' — ' + job.error)
      }
      save(true)
    } finally {
      active.delete(job.id)
      emit()
      schedule()
    }
  }

  /** 取消：正在跑 → 标记取消（到下一个检查点停下）；排队中 → 直接变已取消。 */
  function cancelJob(id) {
    const job = jobs.find((item) => item.id === id)
    if (!job) throw new Error('找不到这个任务')
    if (job.status === 'running') {
      job._canceled = true
      for (const step of job.steps) if (step.status === 'running') step.detail = '正在取消…'
      log('info', '取消任务：' + job.title)
      emit()
      return { canceled: true }
    }
    if (job.status === 'queued') {
      job.status = 'canceled'
      job.result = '已取消'
      job.finishedAt = Date.now()
      log('info', '取消排队任务：' + job.title)
      emit()
      return { canceled: true }
    }
    throw new Error('这个任务已经结束，不能取消')
  }

  /** 从队列列表里移除一条（排队中 / 已结束的都能删；正在跑的先取消）。 */
  function removeJob(id) {
    const index = jobs.findIndex((item) => item.id === id)
    if (index < 0) throw new Error('找不到这个任务')
    const job = jobs[index]
    if (job.status === 'running') throw new Error('任务正在运行：先点「取消」，等它停下再删除')
    jobs.splice(index, 1)
    emit()
    return { removed: true }
  }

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
    const processed = Object.values(state.processed).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 50)
    return {
      app: { version: '1.0.0', startedAt: state.startedAt, now: Date.now() },
      settings: {
        hasKey: !!settings.llm.apiKey,
        model: settings.llm.model || '（未配置）',
        visionModel: settings.visionModel || '',
        concurrency: concurrency(),
        workspaceDir: settings.workspaceDir,
        outputDir: settings.outputDir,
      },
      lastError: state.lastError,
      counters: state.counters,
      jobs: jobs.slice(-30).map(snapshotJob).reverse(),
      activeCount: active.size,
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
    start: () => { log('info', '引擎就绪（按链接生成，并发 ' + concurrency() + '）') },
    enqueue, cancelJob, removeJob, removeNote, snapshot,
    get state() { return state },
    dispose() { save(true) },
  }
}
