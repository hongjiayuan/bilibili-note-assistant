# 第三方许可与致谢

本项目的部分代码来自以下开源项目，遵循它们各自的许可证：

## dsh-video-coursemap（MIT）

- 来源：https://github.com/linner1224/dsh-video-coursemap
- 使用部分：B 站搜索 / 视频信息抓取 / 音频与视频轨下载 / 大模型调用与分类 / 字幕抓取等核心逻辑，
  位于 `lib/coursemap-core.mjs`（已按本项目需要改造并追加导出函数）。
- 版权声明：

```
MIT License

Copyright (c) 2026 dsh-video-coursemap contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 其他依赖

- **Electron**（MIT）— 桌面外壳
- **sherpa-onnx / sherpa-onnx-node**（Apache-2.0）— 本地语音识别推理
- **SenseVoice 模型**（FunAudioLLM/SenseVoice，https://github.com/FunAudioLLM/SenseVoice）— 语音识别模型，按模型仓库的许可证使用，本项目不打包模型文件，由下载脚本获取
- **Silero VAD**（MIT，https://github.com/snakers4/silero-vad）— 语音端点检测模型（本项目仅在有需要时使用其 onnx 模型）
- **whisper.node**（MIT，@fugood/whisper.node）— 可选的本地 Whisper 兜底；默认不使用
- **markdown → docx 生成库**（`vendor/course-notes/`）：本项目作者此前为 DSH 编写的 `dsh-course-notes` 插件代码，MIT

本项目不包含任何 B 站视频、弹幕、评论或字幕内容；生成结果仅保存在使用者本机。
