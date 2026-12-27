'use strict';
const $ = (id) => document.getElementById(id);
const STEP_LABEL = { resolve: '解析', classify: '分类', fetch: '抓取 + 转写', frames: '抽帧识图', summarize: '写笔记', write: '生成 Word' };
const STEP_ICON = { waiting: '○', running: '◐', ok: '✓', fail: '✕', skip: '–' };
const STATUS_TEXT = { queued: '排队中', running: '进行中', done: '已完成', skipped: '已跳过', failed: '失败', canceled: '已取消' };
const STATUS_CLASS = { queued: '', running: 'acc', done: 'ok', skipped: 'warn', failed: 'bad', canceled: '' };
let last = null;
let sigQueue = '';
let sigNotes = '';
const knownJobStatus = {};

function ago(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return s + ' 秒前';
  if (s < 3600) return Math.round(s / 60) + ' 分钟前';
  if (s < 86400) return Math.round(s / 3600) + ' 小时前';
  return Math.round(s / 86400) + ' 天前';
}
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function toast(message, ms) {
  const box = $('toast');
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => box.classList.remove('show'), ms || 2600);
}
function post(url, body) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((res) => res.json());
}
function notify(title, body) {
  try {
    if (typeof Notification === 'undefined') return;
    const send = () => { try { new Notification(title, { body: String(body || '').slice(0, 80) }) } catch { /* 忽略 */ } };
    if (Notification.permission === 'granted') send();
    else if (Notification.permission !== 'denied') Notification.requestPermission().then((p) => { if (p === 'granted') send(); });
  } catch { /* 忽略 */ }
}

function stepsGrid(steps) {
  const grid = el('div', 'steps');
  for (const step of steps || []) {
    const cell = el('div', 'step ' + step.status);
    cell.appendChild(el('div', 'n', (STEP_ICON[step.status] || '○') + ' ' + (STEP_LABEL[step.name] || step.name)));
    cell.appendChild(el('div', 'd', step.detail || ''));
    grid.appendChild(cell);
  }
  return grid;
}

function renderQueue(state) {
  const jobs = state.jobs || [];
  $('queueMeta').textContent = jobs.length ? (jobs.length + ' 个任务 · 进行中 ' + (state.activeCount || 0) + ' / 并行 ' + (state.settings.concurrency || 2)) : ('并行 ' + (state.settings.concurrency || 2));
  const sig = jobs.map((j) => j.id + j.status + (j.title || '') + '|' + j.steps.map((s) => s.status + '~' + s.detail).join(';') + '|' + (j.error || '') + '|' + (j.result || '')).join('||');
  if (sig === sigQueue) return;
  sigQueue = sig;
  const box = $('queue');
  box.textContent = '';
  if (!jobs.length) { box.appendChild(el('div', 'empty', '队列是空的：在上面粘贴视频链接，点「加入队列」')); return; }
  for (const job of jobs) {
    const card = el('div', 'card');
    const top = el('div', 'top');
    top.appendChild(el('span', 'tag ' + (STATUS_CLASS[job.status] || ''), STATUS_TEXT[job.status] || job.status));
    if (job.isCollection) top.appendChild(el('span', 'tag', '合集' + (job.partTitle ? '：' + job.partTitle.slice(0, 20) : '')));
    top.appendChild(el('span', 'sub', job.status === 'running' ? ('开始于 ' + ago(job.startedAt)) : ago(job.createdAt)));
    card.appendChild(top);
    card.appendChild(el('div', 'ttl', job.title || job.link));
    if (job.title && job.title !== job.link) card.appendChild(el('div', 'link', job.link));
    card.appendChild(stepsGrid(job.steps));
    if (job.error) card.appendChild(el('div', 'err', job.error));
    if (job.status === 'done' && job.result) card.appendChild(el('div', 'okmsg', job.result));
    if (job.status === 'canceled' && job.result) card.appendChild(el('div', 'sub', job.result));
    const acts = el('div', 'acts');
    if (job.status === 'running') {
      const cancel = el('button', 'danger', '取消');
      cancel.onclick = () => {
        if (!window.confirm('取消这个任务？')) return;
        post('/api/cancel', { id: job.id }).then((r) => { if (!r.ok) toast(r.error || '取消失败'); else toast('正在取消…'); });
      };
      acts.appendChild(cancel);
    }
    if (job.status !== 'running') {
      const del = el('button', null, '删除任务');
      del.onclick = () => post('/api/queue/delete', { id: job.id }).then((r) => { if (!r.ok) toast(r.error || '删除失败'); });
      acts.appendChild(del);
    }
    if (acts.childNodes.length) card.appendChild(acts);
    box.appendChild(card);
  }
}

function renderNotes(state) {
  const sig = state.notes.map((n) => n.key + n.at).join('|');
  if (sig === sigNotes) return;
  sigNotes = sig;
  const cards = $('cards');
  cards.textContent = '';
  if (!state.notes.length) { cards.appendChild(el('div', 'empty', '还没有生成笔记')); return; }
  for (const note of state.notes) {
    const card = el('div', 'card');
    const top = el('div', 'top');
    top.appendChild(el('span', 'tag acc', note.subject));
    if (note.meta && note.meta.danmaku) top.appendChild(el('span', 'tag', '弹幕 ' + note.meta.danmaku));
    top.appendChild(el('span', 'sub', ago(note.at)));
    card.appendChild(top);
    card.appendChild(el('div', 'ttl', note.heading));
    if (note.keywords && note.keywords.length) {
      const kw = el('div', 'kw');
      for (const w of note.keywords.slice(0, 6)) kw.appendChild(el('span', 'tag', w));
      card.appendChild(kw);
    }
    const acts = el('div', 'acts');
    const files = note.files && note.files.note;
    if (files) {
      const word = el('button', null, '打开 Word');
      word.onclick = () => post('/api/open', { path: files.docx }).then((r) => { if (!r.ok) toast(r.error || '打开失败'); });
      const md = el('button', null, '查看 Markdown');
      md.onclick = () => post('/api/open', { path: files.md }).then((r) => { if (!r.ok) toast(r.error || '打开失败'); });
      const find = el('button', null, '定位文件');
      find.onclick = () => post('/api/reveal', { path: files.docx }).then((r) => { if (!r.ok) toast(r.error || '定位失败'); });
      acts.appendChild(word); acts.appendChild(md); acts.appendChild(find);
    }
    const del = el('button', null, '删除');
    del.onclick = () => {
      if (!window.confirm('删除这篇笔记？会删掉它的 Word / Markdown 文件，并从学科手册里移除。')) return;
      post('/api/delete', { key: note.key }).then((r) => { if (!r.ok) toast(r.error || '删除失败'); else toast('已删除'); });
    };
    acts.appendChild(del);
    card.appendChild(acts);
    cards.appendChild(card);
  }
}

function render(state) {
  last = state;
  const banner = $('banner');
  if (!state.settings.hasKey) { banner.style.display = 'block'; banner.textContent = '没有找到 API Key：请在环境变量或 data/settings.json 里配置文本模型（LLM_BASE_URL / LLM_MODEL / LLM_API_KEY），识图用 DEEPSEEK_API_KEY。'; }
  else if (state.lastError) { banner.style.display = 'block'; banner.textContent = '最近错误：' + state.lastError; }
  else banner.style.display = 'none';
  renderQueue(state);
  renderNotes(state);
  $('noteMeta').textContent = state.notes.length + ' 篇 · ' + state.manuals.length + ' 个学科';
  $('logs').textContent = (state.logs || []).join('\n');
  $('logCount').textContent = (state.logs || []).length;
  for (const job of state.jobs || []) {
    const prev = knownJobStatus[job.id];
    if (prev && prev !== job.status) {
      if (job.status === 'done') notify('笔记生成完成', job.result || job.title || '');
      else if (job.status === 'failed') notify('生成失败', job.error || job.title || '');
      else if (job.status === 'skipped') notify('已跳过', job.result || job.title || '');
    }
    knownJobStatus[job.id] = job.status;
  }
}

$('collectChk').onchange = () => { $('partRow').classList.toggle('show', $('collectChk').checked); if ($('collectChk').checked) $('partInput').focus(); };

$('restart').onclick = () => {
  if (!window.confirm('重启后台服务？页面会自动重新连接。')) return;
  post('/api/restart', {}).then(() => { toast('正在重启…'); setTimeout(() => location.reload(), 2500); }).catch(() => toast('重启失败'));
};

$('scanForm').onsubmit = (event) => {
  event.preventDefault();
  const link = $('linkInput').value.trim();
  const isCollection = $('collectChk').checked;
  const partTitle = $('partInput').value.trim();
  if (!link) { toast('先粘贴一个 B 站链接或 BV 号'); return; }
  if (isCollection && !partTitle) { toast('勾选了「这是合集」：请填上分P / 这一集的标题'); $('partInput').focus(); return; }
  post('/api/scan', { link, isCollection, partTitle }).then((res) => {
    if (res.ok) { toast('已加入队列'); $('linkInput').value = ''; $('partInput').value = ''; $('linkInput').focus(); }
    else toast('失败：' + (res.error || '未知错误'), 5000);
  }).catch((error) => toast('请求失败：' + error.message, 4000));
};

const source = new EventSource('/api/events');
source.onmessage = (event) => { try { render(JSON.parse(event.data)); } catch { /* 忽略 */ } };
source.onerror = () => { $('banner').style.display = 'block'; $('banner').textContent = '连接断开，重连中…'; };
setInterval(() => { if (last) render(last); }, 1000);
