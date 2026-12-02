/**
 * 依赖方向守护。每条规则都在对应包的 AGENTS.md 里点名，改动规则前请先改文档。
 *
 * 分层：sdk/protocol ← sdk ← chat-ui；server 只依赖 sdk/protocol 与 sdk 数据入口；
 * sdk 数据入口禁 React/Vue；React 仅限 hooks/ 与 Kit React 接入，Vue 仅限 hooks-vue/ 与 Kit Vue 接入；
 * chat-ui / chat-ui-vue 互不依赖且禁 server；
 * antd 仅限 apps/console（ADR-0015）。
 */
const sdkReact = "^packages/sdk/src/(hooks/|providers/kit/react/|(chat|sessions|files|agents|usage|auth)/hooks/)";
const sdkVue = "^packages/sdk/src/(hooks-vue/|providers/kit/vue/|(chat|sessions|files|agents|usage|auth)/hooks-vue/)";
const sdkEntryModules =
	"chat|sessions|files|usage|auth|messages|config|request|stream|providers|providers/kit|providers/kit/react|providers/kit/vue|providers/session-events|providers/bailian|protocol|hooks|hooks-vue|chat/hooks|chat/hooks-vue|sessions/hooks|sessions/hooks-vue|files/hooks|files/hooks-vue|agents/hooks|agents/hooks-vue|usage/hooks|usage/hooks-vue|auth/hooks|auth/hooks-vue";
const sdkPublicSources = `^packages/sdk/src/(state\\.ts|(${sdkEntryModules})/index\\.ts)$`;
const sdkPublicDist = `^packages/sdk/dist/(state|${sdkEntryModules})\\.(js|d\\.ts)$`;

const collaborationSdkSource = "^packages/collaboration-sdk/src/";
const collaborationNodeSource = `${collaborationSdkSource}node/`;
const collaborationNodeEntry =
	"^packages/collaboration-sdk/dist/node(\\.js|/index\\.d\\.ts)$|(^|/)@openagentkit/collaboration-sdk/node$";

module.exports = {
	forbidden: [
		{
			name: "collaboration-center-headless",
			comment: "协同中心可独立部署，仅通过 SDK 公开数据入口复用分帧",
			severity: "error",
			from: { path: "^packages/collaboration-center/src/" },
			to: { path: "^apps/|^packages/chat-ui|node_modules/(react|react-dom|vue)/" },
		},
		{
			name: "collaboration-browser-no-node",
			comment: "协同 SDK 的浏览器入口与共享代码只使用 Web 平台 API",
			severity: "error",
			from: { path: "^packages/collaboration-sdk/src/", pathNot: collaborationNodeSource },
			to: { dependencyTypes: ["core"] },
		},
		{
			name: "collaboration-browser-no-node-adapter",
			comment: "协同 SDK 的浏览器与共享代码不加载 Node 工具和执行器",
			severity: "error",
			from: { path: "^packages/collaboration-sdk/src/", pathNot: collaborationNodeSource },
			to: { path: `${collaborationNodeSource}|${collaborationNodeEntry}` },
		},
		{
			name: "collaboration-client-no-server-or-ui",
			comment: "协同 SDK 运行时通过 HTTP 和 WebSocket 连接中心，Demo 使用独立服务",
			severity: "error",
			from: { path: "^packages/collaboration-sdk/src/" },
			to: { path: "^apps/|^packages/collaboration-center/|^packages/chat-ui|node_modules/(react|vue)/" },
		},
		{
			name: "server-agents-chat-no-upstream-sdk",
			comment: "ADR-0033：Agents API 对话运行时直接走 HTTP，仅复用 Kit 协议和分帧",
			severity: "error",
			from: { path: "^apps/server/src/gateway/(agents-chat(-events|-tools)?|session-api)\\.ts$" },
			to: { path: "node_modules/@openagentpack/sdk/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "server-no-directory-sdk",
			comment: "ADR-0018：Kit 资源发布只使用 SDK 对象入口，不依赖目录项目或源码版本",
			severity: "error",
			from: { path: "^apps/server/src/" },
			to: { path: "@openagentpack/sdk/dist/project-(workspace|versions)" },
		},
		{
			name: "server-database-drivers-in-store",
			comment: "Kit 数据库驱动由服务端 Store 层持有",
			severity: "error",
			from: { path: "^apps/server/src/", pathNot: "^apps/server/src/store/" },
			to: { path: "(^|/)(mysql2|pg)(/|$)|^(node:)?sqlite$", dependencyTypesNot: ["type-only"] },
		},

		{
			name: "no-circular",
			comment: "循环依赖会让分层与打包顺序失效",
			severity: "error",
			from: {},
			to: { circular: true },
		},
		{
			name: "sdk-protocol-no-kit-layers",
			comment: "SDK /protocol 子入口是同构契约层，不得依赖 SDK 其他入口、chat-ui 或 apps",
			severity: "error",
			from: { path: "^packages/sdk/src/protocol/", pathNot: "\\.test\\.ts$" },
			to: { path: "^packages/sdk/src/(?!protocol/)|^packages/chat-ui/src|^apps/" },
		},
		{
			name: "sdk-protocol-no-upstream-sdk-runtime",
			comment:
				"SDK /protocol 只允许 type-only 引用 @openagentpack/sdk 主入口；运行时映射只能走浏览器安全的 ./session-events 子路径",
			severity: "error",
			from: { path: "^packages/sdk/src/protocol/", pathNot: "\\.test\\.ts$" },
			to: {
				path: "node_modules/@openagentpack/sdk/dist/index\\.js$",
				dependencyTypes: ["npm"],
			},
		},
		{
			name: "sdk-data-no-react",
			comment: "SDK 数据处理入口必须能在 Node 与 WebView 同跑：禁 React、react-dom、Radix",
			severity: "error",
			from: { path: "^packages/sdk/src/", pathNot: sdkReact },
			to: { path: "node_modules/(react|react-dom|@radix-ui)/" },
		},
		{
			name: "sdk-data-no-vue",
			comment: "SDK 数据处理入口必须能在 Node 与任意 UI 框架同跑：禁 vue",
			severity: "error",
			from: { path: "^packages/sdk/src/", pathNot: sdkVue },
			to: { path: "node_modules/vue/" },
		},
		{
			name: "sdk-vue-no-react",
			comment: "Vue adapter 只包装 SDK 数据能力，不得依赖 React、Radix、chat-ui 或 apps",
			severity: "error",
			from: { path: sdkVue },
			to: {
				path: "node_modules/(react|react-dom|@radix-ui)/|^packages/chat-ui/src|^packages/chat-ui-vue/src|^apps/",
			},
		},
		{
			name: "chat-ui-vue-no-react",
			comment: "Vue 组件库不得依赖 React 版 chat-ui、React、Radix React 或 apps",
			severity: "error",
			from: { path: "^packages/chat-ui-vue/src" },
			to: { path: "node_modules/(react|react-dom|@radix-ui)/|^packages/chat-ui/src|^apps/" },
		},
		{
			name: "sdk-data-no-react-adapter",
			comment: "SDK 数据实现不得反向导入共享 React 工具或任一功能的 React 接入",
			severity: "error",
			from: { path: "^packages/sdk/src/", pathNot: sdkReact },
			to: { path: sdkReact },
		},
		{
			name: "sdk-data-no-ui-layers",
			comment: "SDK 数据入口不得反向依赖 chat-ui 或 apps（包括 Console 管理业务）",
			severity: "error",
			from: { path: "^packages/sdk/src/", pathNot: sdkReact },
			to: { path: "^packages/chat-ui/src|^apps/" },
		},
		{
			name: "sdk-react-no-chat-ui-server",
			comment: "React adapter 只包装 SDK 数据能力，不得依赖 chat-ui 或 server",
			severity: "error",
			from: { path: sdkReact },
			to: { path: "^packages/chat-ui/src|^apps/" },
		},
		{
			name: "sdk-hooks-boundary",
			comment: "通用 hooks 只依赖状态、协议与内部工具，不依赖 Kit 或功能工作流",
			severity: "error",
			from: { path: "^packages/sdk/src/hooks/", pathNot: "\\.test\\.tsx?$" },
			to: { path: "^packages/sdk/src/(?!hooks/|state\\.ts$|protocol/|internal/)" },
		},
		{
			name: "sdk-kit-react-boundary",
			comment: "Kit React 接入只依赖 Kit 自身，不依赖其他 Provider 或功能工作流",
			severity: "error",
			from: { path: "^packages/sdk/src/providers/kit/react/", pathNot: "\\.test\\.tsx?$" },
			to: { path: "^packages/sdk/src/(?!providers/kit/)" },
		},
		{
			name: "sdk-stream-boundary",
			comment: "Stream 只依赖 protocol 与内部取消工具，不得反向依赖 Request/Provider/Chat",
			severity: "error",
			from: { path: "^packages/sdk/src/stream/", pathNot: "\\.test\\.ts$" },
			to: { path: "^packages/sdk/src/(?!stream/|protocol/|internal/)" },
		},
		{
			name: "sdk-request-boundary",
			comment: "Request 只依赖自身、协议与内部取消工具；可以消费 Stream，不得依赖功能模块",
			severity: "error",
			from: { path: "^packages/sdk/src/request/", pathNot: "\\.test\\.ts$" },
			to: { path: "^packages/sdk/src/(?!request/|stream/|protocol/|internal/)" },
		},
		{
			name: "sdk-provider-boundary",
			comment: "Provider 只依赖请求、协议、纯消息转换与独立目录读取，不反向依赖功能工作流",
			severity: "error",
			from: { path: "^packages/sdk/src/providers/", pathNot: "\\.test\\.ts$|/fixtures/" },
			to: {
				path: "^packages/sdk/src/(?!providers/|request/|stream/|protocol/|messages/|internal/|sessions/load-directory\\.ts$)",
			},
		},
		{
			name: "sdk-session-directory-loader-boundary",
			comment: "Client 共用的会话目录读取只依赖协议与取消工具，不能依赖 Client、状态或会话工作流",
			severity: "error",
			from: { path: "^packages/sdk/src/sessions/load-directory\\.ts$" },
			to: { path: "^packages/sdk/src/(?!protocol/|internal/)" },
		},
		{
			name: "sdk-state-boundary",
			comment: "通用状态只依赖协议，不得反向依赖请求、Provider、会话或应用业务",
			severity: "error",
			from: { path: "^packages/sdk/src/state\\.ts$" },
			to: { path: "^packages/sdk/src/(?!protocol/)|^packages/chat-ui/|^apps/" },
		},
		{
			name: "apps-sdk-public-entries",
			comment: "应用只能消费 SDK 的公开入口，不得依赖私有源码或构建分片（ADR-0025）",
			severity: "error",
			from: { path: "^apps/" },
			to: {
				path: "^packages/sdk/(src|dist)/",
				pathNot: [sdkPublicSources, sdkPublicDist],
			},
		},
		{
			name: "sdk-chat-boundary",
			comment: "聊天核心不反向依赖 Composer 或其他功能工作流；公开聚合入口可导出 Composer",
			severity: "error",
			from: {
				path: "^packages/sdk/src/chat/",
				pathNot: "\\.test\\.ts$|^packages/sdk/src/chat/(hooks/|hooks-vue/|index\\.ts$|composer\\.ts$)",
			},
			to: { path: "^packages/sdk/src/(chat/composer\\.ts$|sessions/|files/|agents/|usage/|auth/)" },
		},
		{
			name: "sdk-message-transform-boundary",
			comment: "消息转换只处理协议快照与展示数据，不依赖网络、后端接入或 Chat 状态",
			severity: "error",
			from: { path: "^packages/sdk/src/messages/", pathNot: "\\.test\\.ts$" },
			to: { path: "^packages/sdk/src/(?!messages/|protocol/)" },
		},
		{
			name: "sdk-data-no-bailian",
			comment: "百炼 SDK 转换仅从 providers/bailian 独立入口加载；其他功能模块不引入",
			severity: "error",
			from: {
				path: "^packages/sdk/src/",
				pathNot: "\\.test\\.tsx?$|^packages/sdk/src/(providers/bailian/|protocol/)",
			},
			to: { path: "^packages/sdk/src/providers/bailian/|node_modules/@openagentpack/sdk/" },
		},
		{
			name: "chat-ui-must-not-depend-on-server",
			comment: "组件库不得引入服务端代码或凭据",
			severity: "error",
			from: { path: "^packages/chat-ui/src" },
			to: { path: "^apps/server/src" },
		},
		{
			name: "server-must-not-depend-on-ui",
			comment: "apps/server 只依赖 protocol 与 SDK 数据入口；不得引入 React adapter/chat-ui/web/console",
			severity: "error",
			from: { path: "^apps/server/src" },
			to: { path: `${sdkReact}|^packages/chat-ui/src/|^apps/(web|console|storybook)/` },
		},
		{
			name: "eval-node-only-consumers",
			comment: "kit-eval 是 Node 侧评测管线（碰 SDK 与本地 workspace）：只允许 cli/server 消费，浏览器侧包禁止 import",
			severity: "error",
			from: { path: `^(apps/web|apps/console|packages/chat-ui)|${sdkReact}` },
			to: { path: "^packages/eval" },
		},
		{
			name: "collaboration-file-tools-isolation",
			comment: "共享文件契约和文本处理只依赖同层和平台无关依赖",
			severity: "error",
			from: { path: `${collaborationSdkSource}file-tools/` },
			to: { path: `${collaborationSdkSource}(?!file-tools/)|^apps/` },
		},
		{
			name: "collaboration-node-core-isolation",
			comment: "Node 目录校验与执行原语依赖共享契约，由工具实现调用",
			severity: "error",
			from: { path: `${collaborationNodeSource}core/` },
			to: { path: `${collaborationSdkSource}(?!node/core/|file-tools/)|^apps/` },
		},
		{
			name: "collaboration-node-only-consumers",
			comment: "仓库内的 Node 入口供 Kit Server 和协同 SDK 使用",
			severity: "error",
			from: { path: "^(apps|packages)/", pathNot: "^(apps/server|packages/collaboration-sdk)/" },
			to: { path: collaborationNodeEntry },
		},
		{
			name: "collaboration-node-public-entry",
			comment: "其他包经公开 Node 入口访问本机工具",
			severity: "error",
			from: { path: "^(apps|packages)/", pathNot: "^packages/collaboration-sdk/" },
			to: {
				path: `${collaborationSdkSource}(node|file-tools)/|^packages/collaboration-sdk/dist/(node/|file-tools/|(search-worker|bash-job-worker)\\.js$)`,
				pathNot: collaborationNodeEntry,
			},
		},
		{
			name: "browser-no-sdk-runtime-import",
			comment:
				"浏览器产物不得 runtime import @openagentpack/sdk 主入口（Node-only bundle）。只允许 import type，或走 ./session-events 子路径",
			severity: "error",
			from: { path: "^(apps/web|apps/console|packages/(sdk|chat-ui))/src" },
			to: {
				path: "node_modules/@openagentpack/sdk/dist/(index|project-workspace|project-versions|file-lifecycle|scan-lifecycle)\\.js$",
				dependencyTypes: ["npm"],
			},
		},
		{
			name: "no-inner-network-deps",
			comment: "全仓零内网依赖（开源就绪约束，见 ADR-0002）",
			severity: "error",
			from: {},
			to: { path: "node_modules/@ali(fe)?/" },
		},
		{
			name: "antd-console-only",
			comment: "antd 仅限管理端（ADR-0015）：apps/console 之外的源码禁止依赖 antd 与 @ant-design/*",
			severity: "error",
			from: { pathNot: "^apps/console/" },
			to: { path: "node_modules/(antd|@ant-design)/", dependencyTypes: ["npm"] },
		},
		{
			name: "no-orphans",
			comment: "未被子引用的源码文件通常意味着遗漏的 barrel 导出或死代码",
			severity: "warn",
			from: {
				orphan: true,
				pathNot: [
					"\\.(d|test|spec)\\.ts$",
					"(^|/)tests?/",
					"(^|/)fixtures/",
					"(^|/)scripts?/",
					"^scripts/skills/src/[^/]+/examples/", // 独立编译的文档入口，见 docs/architecture.md
					"(^|/)bin/",
					"\\.(config|rc)\\.(c|m)?js$",
					"(^|/)(tsup|vite|vitest).config.ts$",
					sdkPublicSources, // 明确声明的功能子入口由构建直接消费，见 ADR-0026
					`${collaborationSdkSource}(browser/(index|search-worker)|node/(index|search-worker|tools/bash/job-worker))\\.ts$`, // 协同 SDK 构建入口
					"(^|/)apps/storybook/(source\\.config\\.ts|lib/|app/)",
				],
			},
			to: {},
		},
	],
	options: {
		// 保留指向本地工具构建入口的依赖边，构建产物本身不参与遍历。
		exclude: "(^|/)(?:(?<!packages/collaboration-sdk/)dist|\\.next|\\.source|out|public/skills)/",
		doNotFollow: { path: "node_modules|^packages/collaboration-sdk/dist(/|$)" },
		tsPreCompilationDeps: true,
		enhancedResolveOptions: {
			exportsFields: ["exports"],
			conditionNames: ["import", "require", "node", "default", "types"],
			extensions: [".ts", ".tsx", ".js", ".jsx", ".vue", ".json"],
		},
		reporterOptions: { dot: { collapsePattern: "^(node_modules|dist)/+" } },
	},
};
