# HappyWan 剪辑助手

本地试用版面向 Premiere Pro 25.6 及以上版本。插件使用个人北京工作空间，直接访问百炼。工程和素材始终由剪辑师选择，不需要自建服务。

## 在 Premiere 中打开

1. 完全退出再启动 Premiere Pro，打开「窗口 → UXP 增效工具 → HappyWan 剪辑助手」（英文界面为 Window → UXP Plugins）。若菜单里已有此项，跳过安装。
2. 若未出现，检查「设置 → 插件」中的 UXP 开发者模式并重启。Mac 本机加载目录为 `~/Library/Application Support/Adobe/UXP/Plugins/External/com.openagentkit.happywan_0.1.0/`。这是用户级试用目录，是否自动发现取决于宿主版本。
3. 如仍无法发现，使用 UXP Developer Tool 的 Add Plugin 选择 `dist/HappyWan/manifest.json` 再 Load，或用 Creative Cloud Desktop 打开 `dist/HappyWan-0.1.0.ccx`。这是本地打包的未签名压缩包，未通过 Adobe 市场审核。不要同时加载多个相同 ID 的副本。
4. 在「配置百炼」核对 Base URL，填入新 API Key，选择当前可用且能看图、调用 Function 的 MA 模型。默认模型可改。密钥只交给宿主的 SecureStorage，切换工作空间应重新填写。测试连接只读取 MA 列表和 MCP 工具清单，不能证明 HappyWan 已开通。
5. 打开并保存一个测试工程，选择「作品目录」。使用长期保留的本地文件夹。插件声明 fullAccess 以读取 Premiere 提供的媒体路径、取帧、保存作品和重新导入，MA 只能引用当前工程中插件已登记的素材。清除密钥不会删除已下载的文件及云端资源。

## 先验证零生成费用的部分

可以在空白测试工程中用「文件 → 导入」选择随附的 `dist/Acceptance/HappyWan-3s.xml`，打开「HappyWan · 三秒补镜验收」序列。两段素材均为合成测试图，25 fps，125 帧，间隔 75 帧。若 XML 解析或路径关联失败，请手动导入同目录两个 MP4，放在同一视频轨的第 0 秒和第 8 秒。此步骤无需上传文件。

- 先在序列放置两个镜头，留出 3 秒，选中两个视频片段。点击「两镜之间」，核对上一镜末帧、下一镜头首帧和时长。取帧使用序列实际画面，可能包含字幕或其他轨道。调整取帧顺序后也能再次改回。
- 填写提示词，选择 480P、3 秒、每组 3 条，点击「核对本批任务」。按示例北京原价应显示输入 0 秒、输出 9 秒、约 2.70 元。点击「返回修改」不应生成任何付费任务。图片、视频面板用一行独立的 `---` 分隔多组提示词。
- 普通本地和素材箱视频以完整选定文件作为输入。剪短过的素材请用「更多取材 → 截取选中片段」，需要 Adobe Media Encoder 及 H.264 MP4 的 .epr 预设。仅处理源素材入出点，会校验输出时长。变速、嵌套、带特效的最终画面或无法验证时，请手动导出所需范围再选文件。
- MA 和付费任务均可独立使用。若只想检查面板和草稿，跳过后面的云端操作。

## 验证生成、助手和恢复

- **视频。** 测试文字、首帧、尾帧、首尾帧、图片/音视频参考、编辑、向前和向后延长。输入视频另计费，智能时长按上限估算。仅在确认本批费用后提交。作品按任务逐项保存，未取得任务 ID 且受理未知时先到百炼核对。重开后用「作品」查询已有 ID。链接失效时不会自动重新生成。
- **预览和导入。** 先在作品里查看样片，同一次面板会话可选择「重生高清」，修改后重新确认。多组提示词会带回整份草稿，请删除无需重生的组。超出面板预览容量或本机无法解码时直接导入。导入使用当前素材箱，序列应保持原样。重开工程检查作品能继续播放。
- **图片。** 依次验证 `bailian_image_gen`、`bailian_image_edit`、`bailian_image_fusion`。需要开通 TextGenerateImage。单图与融合输入按工具清单适配，若工作空间不接受内联图像，请换成可访问的 HTTPS 图片地址。图片单价由用户按账号填写，未知费用不会标为免费。作品可转为视频首帧、尾帧或参考图。
- **MA。** 点击「自动准备 MA 剪辑助手」，核对将复用或创建的资源后确认。MA 会话和图片工具可能产生费用。授权当前工程后发送「帮我补中间这 3 秒」。MA 可请求当前选区或播放头的参考帧，插件通过百炼 Files 上传并回填 Function。面板中已选图片只在勾选看图时附带。一次取材后最多自动补发一轮带图消息。采用草稿不会生成作品。图片 MCP 的付费审批只批准当前一批。
- **异常。** 切换工程或另存为后检查授权隔离。撤销工程授权后，助手不能继续取帧。下载失败只重试下载，导入失败复用本机文件。部分失败时检查原任务，没有确认前不要重新生成。真实素材上传之前应确认有权使用。
- **数据保留。** MA Files 与视频临时上传的生命周期不同，前者可能在工作空间保留 30 天。小图可内联，视频、音频或较大图片走临时上传并以 oss:// 引用，通常 48 小时内有效。该通道仅供试用。视频结果应及时保存，关闭插件期间不会后台下载。

## 构建与测试

在仓库根使用 Node 24.11+ 和根清单指定的 pnpm。新克隆先安装依赖，编译 SDK 与 UI，再构建插件。

```sh
pnpm install --frozen-lockfile
pnpm --filter @openagentpack/kit-chat-ui... build
pnpm --filter premiere test
pnpm --filter premiere build
pnpm --filter premiere preview
```

预览地址为 `http://127.0.0.1:47935`，使用内存模拟宿主和虚拟结果，不会访问云端。构建只打包清单及五个运行文件，自动验证解包内容。可在本机构建时用 `HAPPYWAN_WORKSPACE` 预填工作空间域名。对外分发前用未预填的构建，禁止将 API Key 注入构建产物。

验收 XML 使用本机文件路径，目录迁移后可运行 `node apps/premiere/tests/sequence.mjs` 重新生成测试素材与 XML。这一步使用 ffmpeg、ffprobe 和 xmllint，插件运行时无此依赖。

## 接口依据

[Premiere 面板菜单](https://developer.adobe.com/premiere/uxp/plugins/concepts/panels-and-commands/) · [Adobe 官方调试](https://developer.adobe.com/premiere/uxp/plugins/) · [用户目录加载示例](https://community.adobe.com/bug-reports-733/in-premiere-pro-25-6-beta-my-uxp-plug-in-does-not-load-906630) · [HappyWan](https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference) · [价格](https://help.aliyun.com/zh/model-studio/happywan) · [临时上传](https://help.aliyun.com/zh/model-studio/get-temporary-file-url) · [MA 文件](https://docs.bailian.console.aliyun.com/zh/model-studio/file-upload) · [MA 事件](https://docs.bailian.console.aliyun.com/zh/model-studio/event-post) · [图片 MCP](https://bailian.console.aliyun.com/cn-beijing/store/mcp/detail/TextGenerateImage)
