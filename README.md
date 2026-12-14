<p align="center">
  <img src="src/renderer/assets/logo.svg" alt="QA Assistant" width="80" height="80">
</p>

<h1 align="center">QA Assistant</h1>

<p align="center">
  <em>A fork of <a href="https://github.com/hashfunction/MarkuprPlus">MarkuprPlus</a>, adapted by Quiche Lorraine Games for Windows and Linux.</em>
</p>

<p align="center">
  <strong>You see it. You say it. Your AI fixes it.</strong>
</p>

<p align="center">
  <strong>A Windows and macOS desktop app, CLI, and MCP server for visual feedback.</strong><br>
  Record and annotate from your desktop, process recordings from the terminal, or give your AI agent screen capture tools.
</p>

<p align="center">
  <a href="https://github.com/quiche-lorraine/qa-assistant/releases/latest"><strong>Download for Windows or macOS</strong></a> &middot;
  <a href="#cli">Use the CLI</a> &middot;
  <a href="#mcp-server">Connect an MCP client</a> &middot;
  <a href="markuprx-action/README.md">GitHub Action</a>
</p>

> **Internal fork.** This repository is the Quiche Lorraine Games fork of
> [hashfunction/MarkuprPlus](https://github.com/hashfunction/MarkuprPlus), adapted for
> internal use on Windows and Linux. It is not published to npm.

<p align="center">
  <img src="docs/images/qa-assistant/product-tour-v10-poster.png" alt="QA Assistant product tour" width="900">
</p>

<p align="center">
  Pick a window. Talk through what's wrong. Circle it while it happens.<br>
  Every circle becomes its own issue, with its own screenshot, ready to paste into your coding agent.
</p>

<p align="center">
  <a href="https://github.com/quiche-lorraine/qa-assistant/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://github.com/quiche-lorraine/qa-assistant/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/quiche-lorraine/qa-assistant/actions/workflows/nightly.yml"><img src="https://github.com/quiche-lorraine/qa-assistant/actions/workflows/nightly.yml/badge.svg" alt="Nightly"></a>
  <a href="https://github.com/quiche-lorraine/qa-assistant/actions/workflows/test-action.yml"><img src="https://github.com/quiche-lorraine/qa-assistant/actions/workflows/test-action.yml/badge.svg" alt="Action"></a>
  <a href="https://github.com/quiche-lorraine/qa-assistant/actions/workflows/ci.yml"><img src="https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/quiche-lorraine/qa-assistant/badges/coverage.json" alt="Coverage"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/static/v1?label=version&message=0.1.0&color=blue&style=flat-square" alt="Version 0.1.0"> <!-- x-release-please-version -->
  <img src="https://img.shields.io/badge/desktop-Windows%20%7C%20macOS-lightgrey?style=flat-square" alt="Desktop app for Windows and macOS">
  <a href="#cli"><img src="https://img.shields.io/badge/CLI-qa-assistant-blue?style=flat-square" alt="QA Assistant CLI"></a>
  <a href="#mcp-server"><img src="https://img.shields.io/badge/MCP-server-blue?style=flat-square" alt="MCP server for AI agents"></a>
  <img src="https://img.shields.io/badge/transcription-local%20Whisper-4ade80?style=flat-square" alt="Local Whisper transcription">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square" alt="License"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="#the-loop">The Loop</a> &middot;
  <a href="#what-lands-in-your-folder">Output</a> &middot;
  <a href="#every-surface">Screenshots</a> &middot;
  <a href="#report-providers">Providers</a> &middot;
  <a href="#mcp-server">MCP</a> &middot;
  <a href="#cli">CLI</a>
</p>

---

<p align="center">
  <img src="docs/images/qa-assistant/target-clean.png" alt="An app under review, unmarked" width="290">
  &nbsp;&nbsp;
  <img src="docs/images/qa-assistant/marked-issue-001.png" alt="The same screen with a red freehand ellipse around the problem" width="290">
</p>

<p align="center">
  <em>Hold <code>Ctrl</code> on Windows or <code>Cmd</code> on macOS, circle the problem, keep talking. That stroke becomes <code>MX-001</code>.</em>
</p>

## The Problem

Your coding agent can't see your screen. So you stop working and start transcribing: describe the layout bug in prose, take a screenshot, crop it, drag it into the right place, explain which part matters. You speak at 150 words per minute and type at 60, and the context leaks out on the way.

## The Solution

QA Assistant is a **Windows and macOS desktop app**, with a **CLI**, **MCP server**, and **GitHub Action** for automated workflows. The desktop app lives in the Windows system tray or macOS menu bar. It records the exact window you point at, listens while you narrate, and lets you draw on the live screen without blocking your clicks. When you stop, it transcribes on-device, aligns your words to each mark, and writes a report your agent can act on — one finding per circle, each with its own annotated frame.

| Use QA Assistant as | What you can do | Get started |
|---|---|---|
| **Windows desktop app** | Record your screen and voice, draw live annotations, and review reports from the system tray. | [Download for Windows](https://github.com/quiche-lorraine/qa-assistant/releases/latest) |
| **macOS desktop app** | Capture and annotate from the menu bar on Apple Silicon or Intel Macs. | [Download for macOS](https://github.com/quiche-lorraine/qa-assistant/releases/latest) |
| **CLI** | Analyze existing recordings, watch folders, and generate reports in scripts. | [CLI commands](#cli) |
| **MCP server** | Let an AI coding agent capture screenshots, record sessions, and receive structured reports. | [Connect your agent](#mcp-server) |
| **GitHub Action** | Process recordings in your GitHub Actions workflows. | [Action setup](markuprx-action/README.md) |

```
Windows: Ctrl+Shift+F → talk → Ctrl-drag → Ctrl+Shift+F → paste into your agent
macOS:   Cmd+Shift+F  → talk → Cmd-drag  → Cmd+Shift+F  → paste into your agent
```

## The Loop

### 1. Press the capture shortcut and pick your target

Use `Ctrl+Shift+F` on Windows or `Cmd+Shift+F` on macOS.

<img src="docs/images/qa-assistant/popover-ready.png" alt="The QA Assistant popover in its Ready To Capture state" width="320" align="right">

The picker opens above every window. Whatever is under your cursor lights up — click it and the recorder locks onto that window alone, and stays locked through moves, resizes, and app switches. Region and full-display modes are one click away when a finding needs a wider frame.

If the window's identity or native geometry ever becomes ambiguous mid-session, capture **stops** rather than widening to whatever is behind it. You never ship a frame you didn't mean to share.

The capture controls live in one portrait popover, accessible from the Windows system tray or macOS menu bar.

<br clear="right">

### 2. Talk while you work

Keep clicking through your app as usual. QA Assistant records the window and your microphone together, then transcribes with Whisper on-device after you stop.

The picker, the drawing canvas, and the recording HUD are all excluded from screen capture at the OS level — **nothing QA Assistant draws ends up in your video.** Only your app does, plus the strokes you meant to leave.

### 3. Hold `Ctrl` (Windows) or `Cmd` (macOS) and draw

<img src="docs/images/qa-assistant/marked-issue-003.png" alt="A red hand-drawn ellipse around the tab bar of the app under review" width="250" align="right">

Hold the modifier key and drag to paint straight onto the live screen — freehand, circle, or highlight, in a colour you choose. Let go of the key and your next normal click both reaches the app underneath **and** saves that mark, clearing the canvas for the next one.

Three circles means three issues, not one screenshot with three scribbles on it. Each finding carries its own PNG, timestamp, tool, and colour.

<br clear="right">

### 4. Press the capture shortcut again to stop

Use `Ctrl+Shift+F` on Windows or `Cmd+Shift+F` on macOS.

<img src="docs/images/qa-assistant/popover-report.png" alt="The popover showing Report Ready with the markdown path copied to the clipboard" width="320" align="right">

Whisper runs, your narration is aligned to each mark, and the report is written to disk. The markdown path lands on your clipboard the moment it's ready — paste it straight into Claude Code, Codex, Cursor, or anything else that reads a file.

Everything for the session goes in one folder: the report, the screenshots, the session video, the narration audio, and the metadata.

<br clear="right">

## Quick Start

### Windows and Linux desktop app (recommended)

Download from the [releases page](https://github.com/quiche-lorraine/qa-assistant/releases/latest). Choose the **Windows installer (`.exe`)**, or for Linux the **AppImage** or the **Debian/Ubuntu package (`.deb`)**.


1. Press `Cmd+Shift+F` (macOS) or `Ctrl+Shift+F` (Windows) and click the window you want.
2. Narrate what you see. Hold `Cmd` / `Ctrl` and drag to mark the live screen.
3. Release the key, then click normally — that saves the mark and clears the canvas. Repeat for every finding.
4. Press the hotkey again to stop. The report path is on your clipboard.

### CLI and MCP server (from a checkout)

This fork is not published to npm. Build the CLI and MCP server from the
repository and link them onto your `PATH`:

```bash
npm install
npm run build:cli && npm run build:mcp
npm link                     # exposes qa-assistant and qa-assistant-mcp
```

```bash
qa-assistant analyze ./recording.mov   # CLI, for recordings you already have
qa-assistant-mcp                       # MCP server, for AI coding agents
```

> **Compatibility:** the public package and commands are `qa-assistant` and
> `qa-assistant-mcp`. Existing `.markuprx` project files, storage paths, and app
> identifiers remain unchanged so upgrades keep their settings and sessions.

## What Lands in Your Folder

One session, one directory:

```
originplayer-test-iphone-20260818-104731/
├── feedback-report.md          # the file you paste
├── feedback-summary.md         # counts and duration
├── metadata.json               # per-issue capture context
├── processing-trace.json       # which provider ran, how long, why it fell back
├── screenshots/
│   ├── marked-issue-001.png    # one frame per mark, your stroke composited in
│   ├── marked-issue-002.png
│   └── marked-issue-003.png
├── session-recording.webm      # the window, with annotations
└── session-audio.webm          # your narration
```

A real, unedited finding from that session:

```markdown
### MX-001

- **Timestamp:** 00:08
- **Tools:** freehand
- **Colors:** #ff3b30

#### User Comment

> So there's a search menu and over here by default, if there's been
> previous searches, it should list out all the searches that have
> happened in the past.

#### Marked Evidence

![Marked issue MX-001](./screenshots/marked-issue-001.png)
```

Each finding carries more than pixels:

| What travels with the issue | Example |
|---|---|
| Its own annotated PNG | `screenshots/marked-issue-001.png` |
| The narration at that moment | `transcript-segment-0001 … 0002` |
| How you marked it | `freehand · #ff3b30` |
| Where it came from | `window:5976:0` · `OriginPlayer Test iPhone` · `darwin` |
| Cursor, active app, and focus hints | captured at the instant you drew |
| Trigger metadata | `annotation`, `manual`, `pause`, or `voice-command` |

Marked issues are numbered `MX-001…`; items that come from narration alone are `FB-001…`.

## Every Surface

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/images/qa-assistant/providers.png" alt="Provider list with live reachability status" width="100%"><br>
      <strong>Report providers</strong><br>
      Fifteen ways to turn a session into a report, each showing whether it's reachable <em>right now</em> — CLI version and path, local port, missing key.
    </td>
    <td width="33%" valign="top">
      <img src="docs/images/qa-assistant/review-editor-dark.png" alt="Review editor with editable category and severity chips" width="100%"><br>
      <strong>Review editor</strong><br>
      Reorder findings, retitle them, change category and severity, and drop the ones that were just thinking out loud.
    </td>
    <td width="33%" valign="top">
      <img src="docs/images/qa-assistant/markdown-preview.png" alt="Live markdown preview inside the review editor" width="100%"><br>
      <strong>Live markdown preview</strong><br>
      See the exact file your agent will read before you save it. Copy it, open the folder, or export.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <img src="docs/images/qa-assistant/popover-recent.png" alt="Recent captures list with item and shot counts" width="100%"><br>
      <strong>Recent captures</strong><br>
      Every session stays on disk with its item and shot counts. Copy any report path back without hunting through Finder.
    </td>
    <td valign="top">
      <img src="docs/images/qa-assistant/hotkeys-dark.png" alt="Hotkey settings and quick reference" width="100%"><br>
      <strong>Hotkeys</strong><br>
      Record, screenshot, and pause are global and rebindable, with the quick reference kept in the panel.
    </td>
    <td valign="top">
      <img src="docs/images/qa-assistant/appearance.png" alt="Accent colour picker with live preview" width="100%"><br>
      <strong>Appearance</strong><br>
      Ten accent colours plus a custom picker, previewed live. Light and dark follow the system.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <img src="docs/images/qa-assistant/recording-settings.png" alt="Recording behaviour and audio input settings" width="100%"><br>
      <strong>Recording &amp; audio</strong><br>
      Countdown before recording, audio waveform feedback, and microphone selection.
    </td>
    <td valign="top">
      <img src="docs/images/qa-assistant/transcription.png" alt="Local transcription and credential settings" width="100%"><br>
      <strong>Transcription &amp; keys</strong><br>
      Whisper runs locally first. OpenAI only receives audio if local recovery fails <em>and</em> you saved a key.
    </td>
    <td valign="top">
      <img src="docs/images/qa-assistant/tray-menu.png" alt="Menu bar context menu" width="100%"><br>
      <strong>Menu bar</strong><br>
      Start a recording, jump to settings, or quit — without opening the popover at all.
    </td>
  </tr>
</table>

## Local Transcription

On desktop startup, QA Assistant downloads the multilingual Whisper **tiny**
model (~75 MB) in the background if no local model is installed. Existing
models are reused. Download progress and retryable errors appear under
**Settings > Advanced > Local Transcription**. Interrupted downloads resume on
the next startup; offline or failed downloads do not block opening the app.
Once downloaded, local transcription works without an internet connection.

## Interface Language

The desktop interface defaults to **English**, including when upgrading from an
installation that previously displayed Traditional Chinese automatically.
Choose **Settings > General > Language > Interface language** to opt into
**Traditional Chinese** or switch back to English. The preference is saved and
applies immediately across open windows without restarting or interrupting a
recording. Resetting General settings restores English.

Interface language is separate from transcription language. Feedback text,
recordings, and generated reports are not translated by this setting.

To add another interface language, register its identifier and display name in
`src/shared/uiLanguage.ts` and its translation catalog in
`src/renderer/i18n/catalogs.ts`. English labels are the source and fallback for
missing translations; mark user-content regions with `translate="no"`.

## Report Providers

Pick the model that turns a capture into a structured report. QA Assistant checks each one **before** you record and shows you what it actually found.

| Provider | Kind | What it uses |
|---|---|---|
| **Codex CLI** | CLI | Your installed CLI or the Codex Mac app's bundled CLI and existing ChatGPT login, in a read-only ephemeral session |
| **Claude Code CLI** | CLI | The Claude Code CLI you're already signed in to |
| **GitHub Copilot CLI** | CLI | Copilot CLI 1.0.83+ with your existing GitHub login, in an isolated tool-free session |
| **OpenCode** | CLI | Your configured OpenCode provider, with a per-run agent that denies every tool action |
| **Cursor Agent CLI** | CLI | Cursor Agent in non-interactive, read-only Ask mode |
| **Qwen Code** | CLI | Qwen Code in safe, non-interactive plan mode with mutation tools excluded |
| **Goose** | CLI | Your configured Goose provider in tool-free chat mode, without profiles or session persistence |
| **Amp** | CLI | Your Amp login with an isolated default-deny tool policy |
| **Kiro CLI** | CLI | Kiro headless mode with only read and grep trusted |
| **Aider** | CLI | Your configured Aider model in dry-run, no-git mode |
| **Ollama** | Local | A model served on `127.0.0.1:11434` — nothing leaves the machine |
| **LM Studio** | Local | An LM Studio server on `127.0.0.1:1234` |
| **Anthropic API** | Cloud | Your own key, stored in the system keychain and used for nothing else |
| **Local rules** | Zero setup | Deterministic report from transcript and marks alone, no credentials |

**Failure is safe by design.** If the provider you picked errors out, the deterministic Local rules report is written anyway, and the popover names the provider and the reason. Your recording, audio, and marks were already on disk before analysis started. An explicit CLI choice never silently becomes an Anthropic call.

Codex CLI, GitHub Copilot CLI, and OpenCode can receive captured screenshots. Transcript-only CLI adapters reject screenshot-only sessions instead of inventing visual findings.

To use **GitHub Copilot CLI**, install or update `copilot`, run `copilot login`
in Terminal, then select **GitHub Copilot CLI** in Report Settings and refresh
providers. Leave the model blank to use your Copilot default, or enter a Copilot
model ID. Discovery verifies the installed version; authentication is verified
when a report runs.

Copilot receives the transcript over stdin and screenshots as attachments.
Each report uses a temporary Copilot configuration that reuses only your login
identity (credentials remain in the OS credential store) and default model, not
your plugins, hooks, MCP servers, or saved permissions. All model tools and
custom instructions are disabled. Temporary context is removed after success
or failure. Environment-token authentication is also supported; plaintext
credential fallbacks are not copied into the temporary configuration.

`processing-trace.json` records exactly what happened:

```json
{
  "requestedProvider": "codex-cli",
  "actualProvider": "rules",
  "aiFallbackReason": "Codex analysis exited with status 1.",
  "aiEnhanced": false,
  "totalMs": 4220
}
```

## Why QA Assistant

**Evidence, not footage.** A screen recording leaves your agent a video it can't watch and you a file you have to narrate twice. This gives you separate findings, one annotated frame each, the words you said at that timestamp, and the window and cursor context.

**Local-first.** Whisper runs on your device and Local rules needs no credentials. Cloud transcription and cloud models only run when you explicitly pick them. No account, no telemetry, no analytics.

**It doesn't film itself.** The picker, the drawing canvas, and the recording HUD are content-protected at the OS level. Your marks reach the report; the app's own chrome never reaches the video.

**Fits your workflow.** Windows and macOS desktop apps for daily capture, a CLI for scripts and CI, an MCP server for agents, and a GitHub Action for pull requests.

**Open source.** MIT licensed. Read it, fork it, ship it.

## MCP Server

Give your agent eyes and ears. It can capture screenshots, record your screen with voice, and receive structured reports mid-conversation.

Once the CLI is linked (see [Quick Start](#cli-and-mcp-server-from-a-checkout)), connect GitHub Copilot CLI, the Claude Mac app, or Codex with the setup command:

```bash
qa-assistant integrate copilot
qa-assistant integrate claude-desktop
qa-assistant integrate codex
```

Run the command for each client you use, then restart that client. Claude setup covers both Chat and Code. Codex shares its configuration with its CLI. Add `--dry-run` to preview; existing settings and other servers are preserved, and changed files are backed up. An existing conflicting `qa-assistant` entry requires `--force`. See [client setup and capabilities](README-MCP.md#client-configuration) for details.

For manual setup, **Claude Code** (`~/.claude.json` or project `.mcp.json`), Cursor, and Windsurf take the same shape:

```json
{
  "mcpServers": {
    "QA Assistant": {
      "command": "qa-assistant-mcp",
      "args": []
    }
  }
}
```

### Tools

| Tool | Description |
|------|-------------|
| `capture_screenshot` | Grab the current screen with cursor, active app/window, and focus hints attached. |
| `capture_with_voice` | Record screen and mic for a set duration, and return a structured report. |
| `describe_screen` | Describe what's currently on screen. |
| `start_recording` | Begin an interactive recording session. |
| `stop_recording` | End the session and run the full pipeline. |
| `analyze_video` | Process an existing `.mov` / `.mp4` into Markdown with extracted frames. |
| `analyze_screenshot` | Run a single screenshot through the analysis pipeline. |
| `push_to_github` | Create GitHub issues from a report. |
| `push_to_linear` | Create Linear issues from a report. |

```
You: "The sidebar is overlapping the main content on mobile. Can you see it?"

Agent: [calls capture_screenshot]
       "I can see it — the sidebar is position: fixed with no z-index,
        280px wide with no responsive breakpoint. Fixing the CSS..."
```

Full MCP documentation: [README-MCP.md](README-MCP.md).

## CLI

```bash
qa-assistant analyze ./recording.mov
```

| Command | What it does |
|---|---|
| `qa-assistant analyze <video>` | Turn an existing recording into a structured report |
| `qa-assistant watch [dir]` | Process new recordings from a folder as they land |
| `qa-assistant doctor` | Check your environment for dependencies and configuration |
| `qa-assistant init` | Scaffold configuration |
| `qa-assistant push github <report>` | Create GitHub issues from a report |
| `qa-assistant push linear <report>` | Create Linear issues from a report |

```bash
qa-assistant analyze ./recording.mov --output ./reports
qa-assistant analyze ./recording.mov --template github-issue
qa-assistant analyze ./recording.mov --no-frames        # transcript only
qa-assistant watch ~/Desktop --output ./reports
qa-assistant push github ./report.md --repo myorg/myapp --dry-run
```

**Output templates:** `markdown` (default) · `json` · `github-issue` · `linear` · `jira`
The desktop app also exports `html` and `pdf`.

**Requirements:** Node.js 20.9+ and [ffmpeg](https://ffmpeg.org/) on your `PATH` (`brew install ffmpeg` / `apt install ffmpeg` / `choco install ffmpeg`).

<p align="center">
  <img src="assets/demo-cli.gif" alt="QA Assistant desktop-to-report workflow demo" width="800">
</p>

## Integrations

### GitHub Action

Analyze recordings in CI and post structured feedback on the pull request that needs it:

```yaml
- uses: eddiesanjuan/markuprx-action@v1
  with:
    video-path: ./recordings/
    github-token: ${{ secrets.GITHUB_TOKEN }}
    create-issues: 'true'
```

See [markuprx-action/README.md](markuprx-action/README.md) for every input.

### Issue trackers

Push each finding straight into GitHub Issues or Linear — screenshot, narration, timestamp, and capture context already formatted — from the app, the CLI, or your agent over MCP.

## Keyboard Shortcuts

| Action | macOS | Windows |
|---|---|---|
| Start / stop recording | `Cmd+Shift+F` | `Ctrl+Shift+F` |
| Mark the live screen | hold `Cmd` and drag | hold `Ctrl` and drag |
| Manual screenshot | `Cmd+Shift+S` | `Ctrl+Shift+S` |
| Pause / resume | `Cmd+Shift+P` | `Ctrl+Shift+P` |
| Settings | `Cmd+,` | `Ctrl+,` |

Recording, screenshot, and pause are global and rebindable in **Settings → Hotkeys**. Full reference: [docs/KEYBOARD_SHORTCUTS.md](docs/KEYBOARD_SHORTCUTS.md).

## How It Works

```
                    +-----------+
  Screen + Voice -> | Whisper   | -> Timestamped transcript
                    +-----------+
                         |
                    +-----------+
                    | Aligner   | -> Marks matched to the words around them
                    +-----------+
                         |
                    +-----------+
                    | Provider  | -> Structure and severity (or local rules)
                    +-----------+
                         |
                    +-----------+
                    | Generator | -> Markdown, HTML, JSON, PDF, or tracker-ready
                    +-----------+
```

The pipeline degrades gracefully at every step. No ffmpeg? Transcript-only output. No Whisper model? Timer-based screenshots. No provider? Local rules. A failure anywhere still leaves you a report and the raw session on disk.

For architecture details, see [CLAUDE.md](CLAUDE.md).

## Development

```bash
npm install
npm run dev
```

| Command | Description |
|---------|-------------|
| `npm run dev` | Development mode with hot reload |
| `npm run build` | Build everything (desktop + CLI + MCP) |
| `npm test` | Run all tests |
| `npm run lint` | Lint |
| `npm run typecheck` | Type check |

## Contributing

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/your-feature`
3. Run tests: `npm test && npm run lint && npm run typecheck`
4. Open a Pull Request

See [CONTRIBUTING.md](CONTRIBUTING.md) for full guidelines.

## License

MIT — see [LICENSE](LICENSE).

---

<p align="center">
  <a href="https://github.com/quiche-lorraine/qa-assistant">github.com/quiche-lorraine/qa-assistant</a>
</p>
