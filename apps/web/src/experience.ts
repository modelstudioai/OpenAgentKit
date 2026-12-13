/** 员工端的仓库内复用入口。应用入口和宿主的启动校验各自独立。 */
export { App as EmployeeApp, type EmployeePlazaProps } from "./app.tsx";
export { ExperiencePage, PlazaSection, PlazaView } from "./features/plaza/plaza-view.tsx";
export { ChatUILocaleBridge } from "./i18n/chat-ui-bridge.tsx";
export { initI18n } from "./i18n/index.ts";
export { brandingFromConfig } from "./lib/branding.ts";
export { createAnonymousExperienceController } from "./lib/kit.ts";
