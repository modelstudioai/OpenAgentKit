# Premiere Pro 插件

先读[根规则](../../AGENTS.md)、[架构](../../docs/architecture.md)与[验收](../../docs/validation.md)。

## 职责与不变量

- `src/host.js` 处理本地 WebView 消息。原生设置收集 API Key，使用 UXP SecureStorage。WebView 只收必要字段。生产包禁止包含测试入口和个人密钥。
- `src/premiere.js` 只读取当前工程与选区、导出素材和导入本地作品。导出范围不明时中止。切换工程、另存为或撤权后不得继续上传。
- `src/studio.js` 管理授权和操作。MA Function 采用明确允许的工具名，不能调用任意文件路径、脚本或付费提交。整批确认只能消费一次，受理状态未知不能自动重发。
- `src/panel.jsx` 使用本地 WebView 和 kit-chat-ui。与网络和宿主有关的行为交给桥接层。只支持 Premiere Pro。

## 修改与验证

改交互、权限、确认或回执时同步 [README](README.md) 和相应回归。运行 `pnpm --filter premiere test` 和 `pnpm --filter premiere build`，并按需运行本机模拟预览。实机与真实云端验收分别记录。
