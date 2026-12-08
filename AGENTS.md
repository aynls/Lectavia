# Lectavia

- Lectavia 是桌面音视频转写工具。它接受 Bilibili、YouTube 视频链接及本地音视频文件，先转写音频，再按用户要求整理为本地 `.md` 或 `.txt` 文稿。Bilibili 分 P 可以独立选择和生成。
- `src/` 使用 React 和 TypeScript 实现界面，`src/tasks.ts` 订阅任务状态。`src-tauri/src/tasks.rs` 是桌面 UI 与 MCP HTTP、stdio 共用的任务服务，负责排队、并发、取消与生成。最大并发数由桌面设置写入应用配置，对两个入口同时生效。
- 模型连接配置（含 API Key）保存在系统凭据库中，任务队列仅保存在内存中。应用会记住界面语言和上次选择的输出目录，生成的文稿写入用户选择的目录。
- 媒体处理使用 `yt-dlp` 和 FFmpeg。Windows x64、Linux x64 和 Apple Silicon（macOS 26 及以上）的安装包自带所需媒体工具。语音转写与文稿整理分别配置，使用 OpenAI 兼容的 `/audio/transcriptions` 和 `/chat/completions` 接口。
- 应用文案集中维护在 `src/locales/`。新增、修改或删除界面文字、无障碍标签、弹窗、错误提示及生成文稿所用的内置文案时，同步更新简体中文（`zh-CN`）、日语（`ja`）和英语（`en`），并保持翻译键及插值参数一致。
- Rust 向前端返回翻译键和插值参数。在界面显示错误时按当前语言翻译，系统或外部工具的原始诊断可作为详情保留。
- 如果用户没有明确要求，不要自行添加单元测试，不要考虑兼容性，不需要实机验证。
