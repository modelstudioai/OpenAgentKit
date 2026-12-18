declare const __KIT_DESKTOP_SERVER_URL__: string;
const server = document.querySelector("#server");
if (server) server.textContent = __KIT_DESKTOP_SERVER_URL__;
document.querySelector("#retry")?.addEventListener("click", () => location.replace("?retry=1"));
