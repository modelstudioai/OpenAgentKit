import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerRestaurantApp, restaurantServerInfo } from "./register.mjs";

const server = new McpServer(restaurantServerInfo);
registerRestaurantApp(server, readFileSync(new URL("dist/panel.html", import.meta.url), "utf8"), true);
await server.connect(new StdioServerTransport());
