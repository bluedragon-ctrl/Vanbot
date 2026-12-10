# VanBot setup guide

How to get VanBot running on your computer. For what the app does and how it works inside, see the [README](../README.md).

## Choose how you want to paint

| Way | What you need | Who pays | Where you type |
|---|---|---|---|
| **A. Web app** | An Anthropic API key | The API key's owner, per request | The VanBot page in your browser |
| **B. Claude app (MCP)** | The Claude desktop app or Claude Code, signed in | Your Claude subscription | A normal Claude chat |
| **C. Brush test page** | Nothing else | Free | Paste stroke JSON in the browser |

You can set up more than one. All of them start with step 1.

## 1. Install

You need:

- [Node.js](https://nodejs.org/) 20 or newer (check with `node -v`)
- [Git](https://git-scm.com/), or a ZIP download of the repository

Get the code and install the dependencies:

```powershell
git clone https://github.com/bluedragon-ctrl/Vanbot.git
```

```powershell
cd Vanbot
```

```powershell
npm install
```

If `npm install` fails with `Cannot read properties of null (reading 'edgesOut')`, run `npm install --legacy-peer-deps` once.

## 2. Add your API key (web app only)

Skip this if you only use the Claude app (B) or the brush test page (C).

1. Sign in at <https://platform.claude.com/>, add some credit and create an API key.
2. Create your settings file. On Windows:

   ```powershell
   copy .env.example .env
   ```

   On macOS or Linux use `cp .env.example .env`.
3. Open `.env` in a text editor and put the key after the `=`, with no quotes or spaces:

   ```
   ANTHROPIC_API_KEY=your-key-here
   ```

4. Check that it works. This makes one small paid request:

   ```powershell
   npm run smoke -w @vanbot/server -- "paint a red sun over a blue sea"
   ```

**Keep the key private.** Git ignores `.env`, so it is not committed. Don't send the file to anyone: each person should use their own key.

### Settings you are likely to change

All settings are in `.env`. Restart VanBot after editing it.

| Setting | Default | Meaning |
|---|---|---|
| `MODEL` | `claude-haiku-5-5` | Which Claude model paints in the web app. `claude-sonnet-5-5` paints better and costs more. |
| `CANVAS_WIDTH`, `CANVAS_HEIGHT` | `1024` | Picture size in pixels. |
| `MIN_STEPS_PER_INSTRUCTION` | `3` | Fewest painting rounds per instruction. |
| `MAX_STEPS_PER_INSTRUCTION` | `5` | Most painting rounds per instruction. More steps cost more. |
| `DEFAULT_STYLE` | `classic` | Artist preselected in the menu. |
| `PORT` | `8787` | Port of the API server. |
| `MCP_LIVE_PORT` | `8790` | Port of the live view for the Claude app. |
| `MCP_OUTPUT_DIR` | `paintings` | Folder where the Claude app saves pictures. |

The full list is in the [README](../README.md#settings-env).

## 3. Open the web app

On Windows, double-click **`start.bat`** in the VanBot folder. It installs what is missing, builds, creates `.env` if there is none and opens the app in your browser.

On any system you can do the same from a terminal:

```powershell
npm run dev
```

Then open <http://localhost:5173>. Type an instruction, such as "paint a sunset over the sea", and press Enter.

To stop VanBot, press Ctrl+C in its window or close the window.

| Page | Address | Windows shortcut |
|---|---|---|
| Painting app | <http://localhost:5173> | `start.bat` |
| Brush test page (no API key needed) | <http://localhost:5173/test.html> | `start.bat test` |
| Live view of the Claude app's painting | <http://localhost:8790> | `start.bat live` |

## 4. Connect to the Claude app (MCP)

MCP lets Claude use VanBot as a tool. No API key is needed.

First build VanBot. Do this again after every update of the code:

```powershell
npm run build
```

Then follow the part for your app.

### Claude desktop app

1. Print the configuration for your computer:

   ```powershell
   npm run mcp-config
   ```

2. In the Claude desktop app, open **Settings → Developer → Edit Config**.
3. Add the printed `vanbot` entry under `mcpServers`. If the file has no other servers, the whole file looks like this, with your own paths:

   ```json
   {
     "mcpServers": {
       "vanbot": {
         "command": "C:\\Program Files\\nodejs\\node.exe",
         "args": ["C:\\path\\to\\Vanbot\\packages\\server\\dist\\mcp\\index.js"]
       }
     }
   }
   ```

4. Save the file, then quit the app completely and start it again.

### Claude Code

If you start Claude Code **inside the VanBot folder**, there is nothing to configure: the [.mcp.json](../.mcp.json) file registers the server. Approve it when Claude Code asks.

To use VanBot from other folders, run `npm run mcp-config` and then run the `claude mcp add` command it prints. Add `--scope user` after `claude mcp add` to have it in all your projects.

### Try it

1. Start a new chat and write: `Use VanBot: paint a sunset over the sea in watercolor`.
2. Allow the VanBot tools when Claude asks.
3. Open <http://localhost:8790> to watch the painting appear. If the page doesn't load, run `start.bat live` (or `node tools/live-url.mjs`), which finds the port in use.
4. Ask Claude to save the picture. It goes to the `paintings` folder.

An unsaved picture is lost when the Claude app is closed.

## 5. Let other people on your network use it (optional)

By default only your own computer can open VanBot. To let others on the same network use **your** installation, set both of these in `.env`:

```
HOST=0.0.0.0
APP_PASSWORD=choose-a-long-password
```

Then build and start:

```powershell
npm run build
```

```powershell
npm start
```

Others open `http://<your computer's IP address>:8787` and enter the password. On Windows, `ipconfig` shows the IP address, and the firewall may ask you to allow Node.js.

- Everyone paints with your API key, so you pay for their requests.
- Always set `APP_PASSWORD`. Without it, anyone who can reach the server can spend your credit.
- The connection is not encrypted (plain HTTP). Use it only on a network you trust, and don't expose it to the internet.
- The live view (port 8790) stays available on your computer only.

If the other person has their own computer and key, it is safer for them to follow this guide and run their own copy.

## 6. Update

```powershell
git pull
```

```powershell
npm install
```

```powershell
npm run build
```

Then restart VanBot, and the Claude app if you use MCP.

## Troubleshooting

| Problem | Fix |
|---|---|
| `Node.js is not installed or not on PATH` | Install Node 20 or newer, then open a new terminal. |
| `The server's Anthropic API key is missing or invalid` | Check `ANTHROPIC_API_KEY` in `.env`, then restart VanBot. |
| `Invalid configuration in .env` | The message names the setting that has a wrong value. |
| `Error 401: Password required` | Enter the `APP_PASSWORD` in the password field. |
| The Claude app doesn't show VanBot | Run `npm run build`, check the paths in the config (backslashes must be doubled in JSON), then quit and restart the app. |
| The live view doesn't open | It runs only while a chat is using VanBot. Paint something first, then run `start.bat live`. |
| Port 5173 or 8787 is already in use | VanBot is probably running already. Close the other window, or change `PORT` in `.env` (for 8787). |

To check the MCP server without any Claude app:

```powershell
npm run mcp-smoke -w @vanbot/server
```
