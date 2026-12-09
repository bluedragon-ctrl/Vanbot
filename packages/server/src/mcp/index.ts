/**
 * VanBot as an MCP server, so a Claude app (desktop app, Claude Code) can
 * paint on your subscription instead of the API: Claude calls the tools in a
 * normal chat, the canvas is rendered here with the real brush engine, and a
 * live view shows it in the browser. Talks MCP over stdio.
 *
 * Run: node packages/server/dist/mcp/index.js (after `npm run build`).
 * Settings come from the repo's .env (canvas size, steps, MCP_LIVE_PORT, ...);
 * ANTHROPIC_API_KEY is not used.
 */
// stdout carries the MCP protocol: send all logging to stderr.
console.log = console.error;
console.info = console.error;

const { config } = await import("../config.js");
const { Studio } = await import("./studio.js");
const { createMcpServer } = await import("./tools.js");
const { startLiveView } = await import("./live.js");
const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");

const studio = new Studio(config);
const liveUrl = config.MCP_LIVE_PORT ? await startLiveView(studio, config.MCP_LIVE_PORT) : undefined;
const server = createMcpServer(config, studio, liveUrl);
await server.connect(new StdioServerTransport());
console.error(`[mcp] VanBot MCP server ready (canvas ${config.CANVAS_WIDTH}×${config.CANVAS_HEIGHT}, steps ${config.MIN_STEPS_PER_INSTRUCTION}..${config.MAX_STEPS_PER_INSTRUCTION})`);
// The client closes stdin when it shuts the server down.
// "close" too: a client that dies may close the pipe without a clean end.
process.stdin.on("end", () => process.exit(0));
process.stdin.on("close", () => process.exit(0));
// Watchdog: if the Claude app that started this server is gone without
// closing the pipe (a crash, a killed process), exit instead of holding the
// live view port for good.
const parentPid = process.ppid;
setInterval(() => {
  try {
    process.kill(parentPid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") {
      console.error(`[mcp] the process that started this server (${parentPid}) is gone: exiting`);
      process.exit(0);
    }
  }
}, 5000).unref();
