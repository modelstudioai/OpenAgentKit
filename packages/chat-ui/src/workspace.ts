// 供自带正文渲染的宿主。只重导出同一套工作区组件，不拉入完整产品布局。
export { Chat } from "./components/chat/index.tsx";
export { KitLocaleProvider } from "./components/kit-i18n/index.ts";
export { KitPortalProvider } from "./components/kit-portal/index.tsx";
export { Message } from "./components/message/index.tsx";
export { MessageHeader } from "./components/message-header/index.tsx";
export { MessageList, type MessageListRef } from "./components/message-list/index.tsx";
export { Sender, type SenderProps, type SenderRef } from "./components/sender/index.tsx";
