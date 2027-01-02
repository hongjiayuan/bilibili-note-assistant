# 课程助手 · bilibili-note-assistant

> 粘贴一个 B 站视频链接（或 BV 号），自动生成**图文并茂的 Word 学习笔记**（.docx，WPS 可直接打开）。
> 面向课程/讲座类视频：完整逐字稿 + 关键画面截图 + 彩色标记 + 分节时间轴。

![license](https://img.shields.io/badge/license-MIT-blue) ![platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-lightgrey)

## 懒人安装：把这句话丢给你的 AI 编程助手

> 帮我安装这个软件：https://github.com/hongjiayuan/bilibili-note-assistant
> 克隆仓库，按 README 装依赖、下载模型，打包并安装到桌面（`npm run build -- --install`）；缺 Node / npm / ffmpeg 你帮我装，优先用国内镜像；模型 key 从 `~/.dsh/.credentials.yaml` 读（识图用 `DEEPSEEK_API_KEY`，没有就告诉我怎么配）；装好后用一条 30 分钟左右的 B 站课程实测，把每步耗时和一次生成的大约费用（不缓存）告诉我。

前提：AI 助手能执行命令（如 **DeepSeek Harness**、Claude Code、Codex 等），并给它**完全文件/命令权限**。
AI 会自己读这份 README，下面的步骤和避坑点它都能照着做。

## 功能

- 极简界面：粘贴链接 → 点「加入队列」→ 六步进度 → 出 Word；
- **按链接解析**（支持完整链接 / b23.tv 短链 / BV 号 / av 号），不会像按标题搜索那样搜错；
- **合集 / 多P 视频**：勾选「这是合集」再填要生成的分P标题（或直接填「第3P」），程序在分P / 合集里按标题匹配；匹配不到会列出合集里所有标题；
- **任务队列**：可以连续加入多个任务，后台**并行**生成（默认 2 个同时跑，`concurrency` 可调 1~4）；正在跑的可以**取消**，排队/已结束的可以**删除**；每个任务都有六步进度；
- 6 步流程：**解析 → 分类 → 抓取+转写 → 抽帧识图 → 写笔记 → 生成 Word**；
- 语音转写：**本地 SenseVoice（sherpa-onnx int8）**，30 分钟视频约 45 秒，免费，不走云端；
- 画面理解：ffmpeg 抽帧（场景切换 + 每 20 秒兜底）+ 视觉模型逐帧筛选，只留 PPT/课件/板书/图表/示意图/代码/演示；
- 详细笔记：按约 5000 字分批写，每句有信息的话都记下来，`#### [mm:ss] 小标题` 分节；
- 图片**真正嵌入** Word（带「画面：…」图注），`【术语】【例子】【数据】【注意】【金句】` 等标记彩色加粗；
- 按学科整理：`课程知识地图\<学科>\笔记\<视频标题>.docx`，同时更新 `学习手册.docx` 与 `课程总览.docx`；
- 生成成功后自动清理该视频的中间缓存（音频 / 视频 / 抽帧 / 逐字稿），只清自己的；
- 同一个 BVID + 同一分P 再生成会**自动替换**旧笔记，不会重复；同一合集的不同分P 各自保留；缓存按 BVID+CID 隔离，多P 并行互不干扰；
- **数学公式**：提示词让模型用 LaTeX 写公式（行内 `$...$`、独立成行 `$$...$$`），生成 Word 时转换成 **Word 原生公式（OMML）**——分式、上下标、根号、积分/求和、希腊字母都能正常排版；`.md` 里保留 LaTeX；解析失败时退回纯文本；
- 抽帧兼容所有视频：ffmpeg 滤镜加 `format=yuvj420p`，解决 `yuv420p(tv)` 非全范围视频 mjpeg 编码失败（`Non full-range YUV is non-standard`）导致整段退化成纯文字的问题；
- 写文档时如果目标文件正被 WPS / Word 打开（EPERM / EBUSY），给出「关掉文档后重试」的友好提示；
- 界面 F5 / Ctrl+R 刷新；
- Electron 桌面版：独立窗口、系统托盘（打开 / 开机自启 / 退出）、关窗缩托盘、单实例、完成通知。

## 环境要求

- Windows 10 / 11 x64
- Node.js ≥ 18（推荐 20+）
- ffmpeg（PATH 里，或设置 `settings.json` 的 `ffmpeg`；缺省会尝试 `D:\mingw64\bin\ffmpeg.exe`）
- 能访问：B 站接口、npm 镜像、hf-mirror（下载模型）
- 模型 API Key（见下）

## 快速开始（源码运行）

```powershell
git clone <你的仓库地址>
cd bilibili-note-assistant
npm install            # 安装依赖（sherpa-onnx-node 等 + electron）
npm run fetch-models   # 下载 SenseVoice 模型（约 230MB，带 sha256 校验，走 hf-mirror）
npm start              # 启动本地服务 http://127.0.0.1:3099 （用浏览器打开）
```

以桌面软件运行（开发模式）：`npm run app`

## 打包成桌面版

```powershell
npm run build              # 生成 dist/CourseAssistant/CourseAssistant.exe
npm run build -- --install # 自动复制到 %LOCALAPPDATA%\Programs\CourseAssistant 并创建桌面「课程助手」快捷方式
```

⚠ **必须放在纯英文路径**：Electron 在中文路径下会启动即崩（退出码 0x80000003）。
打包后的应用也可以在任意纯英文目录双击 `CourseAssistant.exe` 运行（免安装）。

## 配置

配置写在 `data/settings.json`（首次运行自动生成/使用默认值），常用字段：

```json
{
  "port": 3099,
  "concurrency": 2,
  "workspaceDir": "C:\\Users\\你\\Documents",
  "outputDir": "C:\\Users\\你\\Documents\\课程知识地图",
  "maxTokens": 8192,
  "visionModel": "deepseek-chat",
  "visionBaseUrl": "https://api.deepseek.com",
  "videoMaxHeight": 720,
  "ffmpeg": null,
  "llm": { "baseUrl": null, "model": null, "apiKey": null }
}
```

### 模型与 Key（三选一，优先级从高到低）

1. **环境变量**：
   - `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY`（或 `OPENAI_BASE_URL` / `OPENAI_API_KEY`）— 写笔记用的文本模型（OpenAI 兼容接口）；
   - `DEEPSEEK_API_KEY`（或 `DEEPSEEK_BASE_URL`）— 识图用的视觉模型（默认 `deepseek-chat`）；
2. **`data/settings.json`**：`llm.baseUrl` / `llm.model` / `llm.apiKey`、`visionApiKey`；
3. **装了 DeepSeek Harness（DSH）时自动读取** `~/.dsh/.credentials.yaml` 与 `~/.dsh/profiles/web/cordis.patch.yml`。

没有视觉模型的 key 也能用：识图那一步会跳过，生成纯文字笔记（不嵌图）。

### 输入方式

- **不是合集**：粘贴单个视频链接（带 `?p=3` 就取第 3P，不带取第 1P）→ 加入队列；
- **是合集 / 多P**：粘贴合集里任意一集的链接（或合集专属链接），勾选「这是合集」，填分P/这一集的标题（也可以只填「第3P」）→ 加入队列；
  - 程序按「完全一致 → 包含 → 相似度」匹配；找不到时会在错误里列出合集里所有标题，改个更准的标题再试；
- 支持：`bilibili.com/video/BV...`、`m.bilibili.com/...`、`b23.tv/...` 短链、直接贴 `BV号` / `av号`、`space.bilibili.com/<mid>/lists/<id>` 合集链接。

### 可选：本地模型文件

`npm run fetch-models` 会下载到 `bin/models/`：

| 文件 | 大小 | 说明 |
| --- | --- | --- |
| `sense-voice/model.int8.onnx` | 228 MB | SenseVoice int8 识别模型 |
| `sense-voice/tokens.txt` | 0.3 MB | 词表 |
| `vad/silero_vad.onnx` | 2.1 MB | Silero VAD（可选，当前转写按固定 25 秒分段，不依赖它） |

## 目录结构

```
server.mjs               HTTP + SSE 本地服务（任务队列 API）
lib/
  engine.mjs             扫描任务引擎（状态、进度、去重、删除）
  pipeline.mjs           核心流水线：分类→抓取→转写→抽帧→写笔记→Word
  coursemap-core.mjs     B 站搜索/视频/音频/AI 调用（来自 dsh-video-coursemap，MIT）
  transcript.mjs         语音转写调度（SenseVoice 本地优先）
  sherpa-asr.mjs         SenseVoice 识别（自读 wav、25s 分段，避开 Electron 外部缓冲区问题）
  frames.mjs             抽帧 + 视觉筛选
  settings.mjs / paths.mjs / llm.mjs
public/                  简洁前端（index.html + app.js）
electron/main.cjs        Electron 外壳：窗口 / 托盘 / 单实例 / 自动启服务
vendor/course-notes/     Markdown → docx 生成库（图片嵌入、彩色标记、Callout）
scripts/fetch-file.mjs   分片下载器（断点续传 + sha256）
scripts/fetch-models.mjs 模型下载
scripts/build.mjs        Electron 打包 / 安装
data/                    运行数据（配置 / 状态 / 日志 / 缓存），已 gitignore
```

## 常见问题（都是踩过的坑）

- **卡在「本地 Whisper」很久？** Whisper 很慢（30 分钟视频 ~19 分钟），本项目默认应该走 SenseVoice（约 45 秒）。如果日志里出现 Whisper，说明 SenseVoice 没起来，看 `data/app.log`。
- **Electron 启动即退（0x80000003）**：路径里有中文。放到纯英文路径。
- **打包后报找不到模块 / package.json 解析失败**：`resources/app/package.json` 不能带 UTF-8 BOM（脚本已处理）。
- **SenseVoice 报 `External buffers are not allowed`**：Electron 内置 Node 不允许原生模块返回外部缓冲区。不要用 `sherpa.readWave()` 和 VAD 的 JS 包装，本项目已改为自读 wav + 固定分段。
- **`npm install` 后少了某个包**：npm 会剪掉不在 package.json 里的包；本项目依赖已全部写进 package.json。
- **识图 key 缺失**：弹「缺少模型 Key」，可以先用纯文字模式，或配置 `DEEPSEEK_API_KEY`。
- **微信公众号/课程视频画面全被过滤？** 调 `visionModel`（换更强的视觉模型）或看 `frames.mjs` 里的提示词；提示词把「底部口语字幕」排除在外，避免把字幕当课件。
- **下载视频很慢**：B 站 CDN 波动；可把 `videoMaxHeight` 调小（如 480）。
- **数学公式显示不对（分式/指数变 `y^n`、`1/(1-n)` 这种纯文本）**：旧版本会把 LaTeX 压成纯文本；新版用 OMML 原生公式，重新生成一次旧笔记即可。若某个公式解析失败会退回纯文本显示，可手动在 Word 里改。
- **抽帧识图失败、提示 `Non full-range YUV is non-standard`**：部分视频是 yuv420p(tv)；新版抽帧滤镜已加 `format=yuvj420p`。
- **写入 Word 报 EPERM / EBUSY**：这个文档正在 WPS / Word 里打开。关掉它再点一次生成。

## 耗时与费用（30 分钟视频实测）

| 步骤 | 耗时 |
| --- | --- |
| SenseVoice 转写 | ~45 秒 |
| 抽帧 + 视觉筛选（约 117 张候选） | ~1 分钟 |
| 写笔记 + 总结 | ~2 分钟 |
| **合计** | **4～5 分钟**（另加视频下载时间） |

费用（不缓存）：语音转写本地免费；识图约 ¥0.12；写笔记约 ¥0.08；**合计约 ¥0.2～0.35/次**（按 DeepSeek 官方价估算，以实际账单为准）。

## 🎀 少女心皮肤与图标

- 界面是粉嫩嫩的甜心版：粉紫渐变背景、圆角卡片、飘浮爱心/樱花/蝴蝶结，按钮、标签、步骤条、滚动条都换成了马卡龙配色；
- 图标 `app.ico` 是学士帽 + 播放键 + 课程卡片 + 爱心星芒的粉色渐变设计（源文件 `scripts/icon.svg`）；
- 重新生成图标：`scripts/make-icon.cjs` 用 Electron 把 SVG 渲染成 16/32/48/64/128/256 的 ico（`npm run icon`，需要把 Electron 放在纯英文路径下运行，因为 Electron 不支持中文路径）；
- `scripts/icon-preview.png` 是 512 窗口截图预览。

## 许可

MIT。部分核心代码来自 **dsh-video-coursemap**（MIT，© 2026 dsh-video-coursemap contributors）与作者的 **dsh-course-notes**，
详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

本项目不包含任何 B 站视频 / 弹幕 / 评论 / 字幕内容；生成结果只保存在使用者本机，请遵守平台条款与版权规定，仅用于个人学习。
