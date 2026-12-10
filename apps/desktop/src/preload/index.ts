import { contextBridge } from "electron";

declare const __KIT_DESKTOP_SERVER_URL__: string;

const apiBaseUrl = typeof __KIT_DESKTOP_SERVER_URL__ === "string" ? __KIT_DESKTOP_SERVER_URL__ : "";

contextBridge.exposeInMainWorld("__OPENAGENTPACK_KIT__", { apiBaseUrl });
