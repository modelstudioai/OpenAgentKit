# Qwen Skydive

Kit 当前支持桌面指针、键盘和观察操作。模型提示已去掉需要覆盖层的动作，遇到高亮或画图请求时改由核验模型用文字描述目标位置。上游覆盖层测试仍用于校验固定版本的执行核心。

Kit 的 `src/input.mjs` 仅在宿主成功发送按下或拖动事件后更新释放位置。接管或目标变化时，宿主在最后成功的位置释放鼠标，恢复时创建独立的输入实例。升级时使用 `pnpm --filter desktop test` 回归拖动中断、分段文本和迟到的取帧结果。

Kit 的 `src/agent.mjs` 将核验模型的澄清问题同步给控制模型，用户回答后沿用原任务的会话。`src/session.mjs` 按完整请求与回复保留最近 127 对记录，另留系统提示和当前请求，满足 256 条消息限制。淘汰旧记录时保留原目标和用户纠正指令，画面仍与对应的观察记录关联。

来自 [QwenAudio/qwen-audio-agent](https://github.com/QwenAudio/qwen-audio-agent/tree/399fda964338fa8fa3a683a3330bda230a79efca/packages/skydive)，固定提交 399fda964338fa8fa3a683a3330bda230a79efca，Apache-2.0。上游 [第三方说明](https://github.com/QwenAudio/qwen-audio-agent/blob/399fda964338fa8fa3a683a3330bda230a79efca/THIRD_PARTY_NOTICES.md)。这里只保留无第三方运行依赖的核心、测试和 desktop/pixel-control.mjs 的 createInput 部分。native/pixel-input.cc 另行适配到 Kit 的 native 目录。`src/model.mjs` 增加由 Kit 注入的推理传输函数，要求核验结果包含 `text`，并将 Qwen-VL 的 0–999 归一化指针坐标还原为模型所看帧的实际像素，`src/input.mjs` 从上游桌面适配器中抽取，类型声明由本仓维护。升级时重新核对授权、取消和模型接口，运行 `node --test vendor/skydive/test/*.test.mjs`。
