'use strict';
const $ = (id) => document.getElementById(id);
const STEP_LABEL = { classify: '分类', fetch: '查找 + 转写', frames: '抽帧识图', summarize: '写笔记', write: '生成 Word' };
const STEP_ICON = { waiting: '○', running: '◐', ok: '✓', fail: '✕', skip: '–' };
let last = null;
let sigNotes = '';
let prevJobKey = '';

function two(n) { return String(n).padStart(2, '0'); }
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
    if (Notification.permission === 'granted') new Notification(title, { body });
    else if (Notification.permission !== 'denied') Notification.requestPermission().then((p) => { if (p === 'granted') new Notification(title, { body }); });
  } catch { /* 忽略 */ }
}

function renderJob(state) {
  const job = state.running || state.lastJob;
  const box = $('job');
  box.textContent = '';
  if (!job) {
    box.appendChild(el('div', 'empty', '还没有生成任务：在上面粘贴视频标题，点「生成笔记」'));
    return;
  }
  const head = el('div', 'head');
  const statusText = state.running ? '进行中' : (job.status === 'done' ? '已完成' : job.status === 'skipped' ? '已跳过' : '失败');
  const cls = job.status === 'done' ? 'ok' : job.status === 'failed' ? 'bad' : job.status === 'skipped' ? 'warn' : 'acc';
  head.appendChild(el('span', 'tag ' + cls, statusText));
  head.appendChild(el('span', 'ttl', job.title || ''));
  box.appendChild(head);
  const steps = el('div', 'steps');
  for (const step of job.steps || []) {
    const cell = el('div', 'step ' + step.status);
    cell.appendChild(el('div', 'n', (STEP_ICON[step.status] || '○') + ' ' + (STEP_LABEL[step.name] || step.name)));
    cell.appendChild(el('div', 'd', step.detail || ''));
    steps.appendChild(cell);
  }
  box.appendChild(steps);
  if (job.error) box.appendChild(el('div', 'sub', '错误：' + job.error));
  else if (!state.running && job.result) box.appendChild(el('div', 'sub', job.result));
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
  if (!state.settings.hasKey) { banner.style.display = 'block'; banner.textContent = '没有找到 API Key：请确认 ~/.dsh/.credentials.yaml 里有 HJY_API_KEY / DEEPSEEK_API_KEY。'; }
  else if (state.lastError) { banner.style.display = 'block'; banner.textContent = '最近错误：' + state.lastError; }
  else banner.style.display = 'none';
  const busy = !!state.running;
  $('scanBtn').disabled = busy;
  $('scanBtn').textContent = busy ? '生成中…' : '生成笔记';
  renderJob(state);
  renderNotes(state);
  $('noteMeta').textContent = state.notes.length + ' 篇 · ' + state.manuals.length + ' 个学科';
  $('logs').textContent = (state.logs || []).join('\n');
  $('logCount').textContent = (state.logs || []).length;
  // 完成/失败通知
  const job = state.running || state.lastJob;
  if (job) {
    const key = job.startedAt + '|' + job.status;
    if (key !== prevJobKey) {
      const wasRunning = prevJobKey && prevJobKey.endsWith('|running');
      prevJobKey = key;
      if (wasRunning && job.status === 'done') notify('笔记生成完成', (job.result || job.title || '').slice(0, 60));
      if (wasRunning && job.status === 'failed') notify('笔记生成失败', (job.error || '').slice(0, 80));
      if (wasRunning && job.status === 'skipped') notify('已跳过', job.result || '非课程内容');
    }
  }
}

$('restart').onclick = () => {
  if (!window.confirm('重启后台服务？页面会自动重新连接。')) return;
  post('/api/restart', {}).then(() => { toast('正在重启…'); setTimeout(() => location.reload(), 2500); }).catch(() => toast('重启失败'));
};

$('scanForm').onsubmit = (event) => {
  event.preventDefault();
  const title = $('scanTitle').value.trim();
  if (!title) { toast('先粘贴一个视频标题'); return; }
  post('/api/scan', { title }).then((res) => {
    if (res.ok) { toast('已开始生成，进度见下方'); $('scanTitle').value = ''; }
    else toast('失败：' + (res.error || '未知错误'), 4000);
  }).catch((error) => toast('请求失败：' + error.message, 4000));
};

const source = new EventSource('/api/events');
source.onmessage = (event) => { try { render(JSON.parse(event.data)); } catch { /* 忽略 */ } };
source.onerror = () => { $('banner').style.display = 'block'; $('banner').textContent = '连接断开，重连中…'; };
setInterval(() => { if (last) render(last); }, 1000);
