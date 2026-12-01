"use strict";
const electron = require("electron");
const apiBaseUrl = "http://127.0.0.1:8787";
electron.contextBridge.exposeInMainWorld("__OPENAGENTPACK_KIT__", { apiBaseUrl });
