# Qwen Skydive

Kit 沿用上游快脑 5 帧、慢脑 10 帧的历史上限。请求接近默认 1 MiB 上限时，优先移除较旧的图片，保留文字和最新观察。快脑输入或提交后，旧画面的纠偏不能覆盖新结果。同一任务接管再交还后仍保留最近一次输入记录。等效回车、提交组合键和同一控件的重复文本先请求核验，滚动不清除防重记录。切换焦点或明确调整指令后重新判断。同一控件重新拆分、合并或改用单个可识别的字符按键输入时，提交前对比完整草稿。仅在本地跟踪最近一次提交和当前草稿，各自最多 16,384 个 UTF-16 码元。可能存在与新消息相同的前缀，因此重复内容有时会留在草稿框。无法推断的剪贴板内容和复杂按键组合不纳入等价比较。每段文本和每次按下按键前由宿主比较决策帧的原生控件引用，焦点提示不传给模型，也不替代权限和窗口校验。

Kit 当前支持桌面指针、键盘和观察操作。模型提示已去掉需要覆盖层的动作，遇到高亮或画图请求时改由核验模型用文字描述目标位置。上游覆盖层测试仍用于校验固定版本的执行核心。

Kit 的 `src/input.mjs` 仅在宿主成功发送按下或拖动事件后更新释放位置。接管或目标变化时，宿主在最后成功的位置释放鼠标，恢复时创建独立的输入实例。升级时使用 `pnpm --filter desktop test` 回归拖动中断、分段文本和迟到的取帧结果。

Kit 的 `src/agent.mjs` 将核验模型的澄清问题同步给控制模型，用户回答后沿用原任务的会话。`src/session.mjs` 按完整请求与回复保留最近 127 对记录，另留系统提示和当前请求，满足 256 条消息限制。淘汰旧记录时保留原目标和用户纠正指令，画面仍与对应的观察记录关联。

来自 [QwenAudio/qwen-audio-agent](https://github.com/QwenAudio/qwen-audio-agent/tree/399fda964338fa8fa3a683a3330bda230a79efca/packages/skydive)，固定提交 399fda964338fa8fa3a683a3330bda230a79efca，Apache-2.0。上游 [第三方说明](https://github.com/QwenAudio/qwen-audio-agent/blob/399fda964338fa8fa3a683a3330bda230a79efca/THIRD_PARTY_NOTICES.md)。这里只保留无第三方运行依赖的核心、测试和 desktop/pixel-control.mjs 的 createInput 部分。native/pixel-input.cc 另行适配到 Kit 的 native 目录。`src/model.mjs` 增加由 Kit 注入的推理传输函数，要求核验结果包含 `text`，并将 Qwen-VL 的 0–999 归一化指针坐标还原为模型所看帧的实际像素，`src/input.mjs` 从上游桌面适配器中抽取，类型声明由本仓维护。升级时重新核对授权、取消和模型接口，运行 `node --test vendor/skydive/test/*.test.mjs`。
