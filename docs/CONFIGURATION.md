# Configuration Guide

This guide covers all markuprx settings and how to customize them for your workflow.

## Table of Contents

- [Accessing Settings](#accessing-settings)
- [General Settings](#general-settings)
- [Recording Settings](#recording-settings)
- [Capture Settings](#capture-settings)
- [Appearance Settings](#appearance-settings)
- [Hotkey Settings](#hotkey-settings)
- [Advanced Settings](#advanced-settings)
- [Configuration File](#configuration-file)
- [Provider File](#provider-file)
- [Reset to Defaults](#reset-to-defaults)

## Accessing Settings

Open the Settings panel using:
- **Keyboard**: `Cmd+,` (macOS) or `Ctrl+,` (Windows/Linux)
- **Menu**: markuprx > Preferences (macOS) or File > Settings (Windows)
- **Tray Icon**: Right-click > Settings

Settings are saved automatically when changed.

## General Settings

### Output Directory

**Default**: `~/Documents/markuprx`

Where markuprx saves your recording sessions. Each session creates a folder with:
- `feedback.md` - The Markdown document
- `screenshots/` - Captured screenshots
- `metadata.json` - Session metadata

To change:
1. Click the **Browse...** button
2. Select your preferred directory
3. The change takes effect immediately

**Tips**:
- Choose a cloud-synced folder (Dropbox, iCloud, etc.) for automatic backup
- Avoid network drives for best performance

### Launch at Login

**Default**: Off

When enabled, markuprx starts automatically when you log in to your computer.

**macOS**: Adds markuprx to Login Items
**Windows**: Creates a startup registry entry
**Linux**: Creates a `.desktop` autostart file

### Check for Updates

**Default**: On

When enabled, markuprx checks for updates on launch and notifies you when a new version is available.

Updates are never installed automatically - you always have control.

## Recording Settings

### Countdown Before Recording

**Default**: 3 seconds
**Options**: 0, 3, or 5 seconds

A countdown timer before recording begins, giving you time to:
- Position your window
- Clear your throat
- Prepare what to say

Set to 0 for immediate recording.

### Show Transcription Preview

**Default**: On

Displays a live transcription overlay during recording, showing:
- What markuprx hears
- Confidence indicators
- Last 100 characters of transcription

Disable if you find it distracting.

### Show Audio Waveform

**Default**: On

Displays a visual audio level indicator during recording, helping you:
- Confirm your microphone is working
- See when voice activity is detected
- Adjust speaking volume

## Capture Settings

### Pause Threshold

**Default**: 1500ms (1.5 seconds)
**Range**: 500ms - 3000ms

How long you must pause speaking before markuprx captures a screenshot.

**Lower values (500-1000ms)**:
- More screenshots captured
- Good for detailed feedback
- May capture unintended screenshots

**Higher values (2000-3000ms)**:
- Fewer screenshots captured
- Good for general overviews
- Requires deliberate pauses

### Minimum Time Between Captures

**Default**: 500ms
**Range**: 300ms - 2000ms

The minimum gap between automatic screenshots, preventing:
- Duplicate screenshots
- Rapid-fire captures during stuttering
- Overwhelming screenshot counts

### Image Format

**Default**: PNG
**Options**: PNG, JPEG

- **PNG**: Lossless quality, larger files, best for text/UI
- **JPEG**: Smaller files, configurable quality, good for photos

### Image Quality (JPEG only)

**Default**: 85%
**Range**: 1-100%

Higher values = better quality but larger files.

Recommended:
- **85-95%**: High quality, reasonable file size
- **70-84%**: Good balance
- **50-69%**: Smaller files, visible compression

### Maximum Image Width

**Default**: 1920px
**Range**: 800px - 2400px

Screenshots wider than this are scaled down, which:
- Reduces file size
- Maintains readability
- Works well in most documents

For 4K displays, consider increasing to 2400px.

## Appearance Settings

### Theme

**Default**: System
**Options**: Dark, Light, System

- **System**: Matches your operating system theme
- **Dark**: Always use dark theme
- **Light**: Always use light theme

### Accent Color

**Default**: Blue (#3B82F6)
**Options**: 9 presets + custom color

The accent color is used for:
- Recording indicator
- Buttons and links
- Focus states
- Progress indicators

Preset colors:
- Blue, Purple, Pink, Red, Orange
- Amber, Emerald, Teal, Cyan

Or use the custom color picker for any color.

## Hotkey Settings

### Toggle Recording

**Default**: `CommandOrControl+Shift+F`

The primary hotkey to start and stop recording sessions.

### Manual Screenshot

**Default**: `CommandOrControl+Shift+S`

Capture a screenshot immediately, regardless of voice activity.

### Customizing Hotkeys

1. Click on a hotkey field
2. Press your desired key combination
3. If there's a conflict, you'll see a warning
4. The new hotkey is saved automatically

**Supported modifiers**:
- `Cmd` (macOS) / `Ctrl` (Windows/Linux)
- `Shift`
- `Alt` / `Option`
- `Ctrl` (macOS)

**Tips**:
- Avoid common system shortcuts
- Test hotkeys in different applications
- Some applications may capture hotkeys before markuprx

### Hotkey Conflicts

If a hotkey conflicts with another application or system shortcut:
1. markuprx shows a warning
2. Try a different combination
3. Consider disabling the conflicting shortcut in the other app

## Advanced Settings

### OpenAI API Key

Your OpenAI API key for transcription. See [Getting Started](GETTING_STARTED.md) for setup instructions.

**Security**: The API key is stored securely using:
- macOS: Keychain
- Windows: Credential Manager
- Linux: Secret Service (libsecret)

### Debug Mode

**Default**: Off

When enabled:
- Verbose logging in DevTools console
- Additional diagnostic information
- Performance metrics

Useful for troubleshooting. Disable for normal use.

### Keep Audio Backups

**Default**: Off

When enabled, markuprx saves the raw audio from each session:
- Stored as `.wav` files in the session folder
- Useful if transcription needs correction
- Increases storage usage

## Configuration File

markuprx stores settings in a JSON file:

**macOS**: `~/Library/Application Support/markuprx/config.json`
**Windows**: `%APPDATA%\markuprx\config.json`
**Linux**: `~/.config/markuprx/config.json`

### Example Configuration

```json
{
  "outputDirectory": "/Users/you/Documents/markuprx",
  "launchAtLogin": false,
  "checkForUpdates": true,
  "defaultCountdown": 3,
  "showTranscriptionPreview": true,
  "showAudioWaveform": true,
  "pauseThreshold": 1500,
  "minTimeBetweenCaptures": 500,
  "imageFormat": "png",
  "imageQuality": 85,
  "maxImageWidth": 1920,
  "theme": "system",
  "accentColor": "#3B82F6",
  "hotkeys": {
    "toggleRecording": "CommandOrControl+Shift+F",
    "manualScreenshot": "CommandOrControl+Shift+S"
  },
  "debugMode": false,
  "keepAudioBackups": false
}
```

**Note**: Editing the config file directly is not recommended. Use the Settings UI instead.

## Provider File

Generic transcription and report providers, and report profiles, are described in
`providers.json`, in the same user data directory as the settings file. The app
creates it on first launch. You can edit it by hand: the app picks up the change
without a restart. Changes made in the app are written back to the same file.

```json
{
  "version": 1,
  "transcriptionProviders": [
    {
      "id": "openrouter-stt",
      "name": "OpenRouter",
      "type": "openai-compatible",
      "baseUrl": "https://openrouter.ai/api/v1",
      "model": "openai/whisper-1",
      "apiKey": { "keychain": "openrouter" }
    }
  ],
  "reportProviders": [
    {
      "id": "eden",
      "name": "Eden AI",
      "type": "eden-ai",
      "baseUrl": "https://api.edenai.run",
      "model": "openai/gpt-4o",
      "apiKey": { "env": "EDENAI_API_KEY" }
    }
  ],
  "profiles": [
    { "id": "playtest", "name": "Playtest", "reportProvider": "eden", "language": "fr" },
    { "id": "claude", "name": "With Claude Code", "reportProvider": "claude-cli" }
  ]
}
```

- `type` is `openai-compatible` (OpenRouter, OpenAI, LM Studio, any server with the
  OpenAI API) or `eden-ai`.
- For Eden AI, `baseUrl` is `https://api.edenai.run`; a trailing `/v2` or `/v3` is ignored.
  A transcription `model` is either the Eden AI provider (`openai`, `deepgram`) or the full
  name (`audio/speech_to_text_async/openai`).
- `baseUrl` must use `https://`; `http://` is accepted only for `localhost`.
- `id` uses lowercase letters, digits, `.`, `_` or `-`, and is unique in its list.
- A profile's `reportProvider` is either an `id` from `reportProviders` or a built-in
  provider such as `claude-cli`, `codex-cli`, `ollama` or `anthropic-api`.
  `format` is `markdown` (default) or `json`; `language` defaults to `en`.
  See [Report Profiles](#report-profiles).

**API keys are never written in this file.** `apiKey` only says where the key is:

- `{ "keychain": "<name>" }`: a key saved from the app, kept in the system keychain
  (Windows Credential Manager, Secret Service on Linux).
- `{ "env": "<VARIABLE>" }`: an environment variable read when the provider is used.

A key written in clear (`"apiKey": "sk-..."`) is refused. If the file is not valid
JSON or does not match this format, the app keeps the last valid configuration and
reports each problem with its location (`line 3, column 5`, or
`reportProviders[0].apiKey`).

### Managing Providers in the App

**Settings > Providers**, in the workspace window, lists the transcription and
report providers of `providers.json`. From there you can:

- **Add** a provider: give a name, a type (OpenAI-compatible or Eden AI), the API
  address, the model and where the key comes from. A key pasted in the form is
  saved in the system keychain under the provider id; the file only names it.
  The id is derived from the name and can't be changed afterwards.
- **Edit** a provider. Leave the key field empty to keep the saved key.
- **Remove** a provider. Its saved key is deleted unless another provider uses
  the same keychain name. A report provider used by a profile can't be removed
  until the profile no longer names it.
- **Test** a provider. The test sends one real, minimal request: a one-second
  silent clip to a transcription provider, a five-token chat to a report
  provider. It may cost a fraction of a cent on a paid API. The test of an open
  form uses what is typed, before it is saved.

The tab also shows the path of `providers.json`, with a button that opens its
folder, and reports any problem found in the file.

### Choosing the Transcription Provider

**Settings > Advanced > Transcription Provider** lists Local Whisper and every entry of
`transcriptionProviders` (setting `transcriptionProvider`, default `local-whisper`).
With a provider selected, the narration audio is sent to it when the recording stops.
If the provider fails (refused key, network error, timeout), the session is not lost:
local Whisper transcribes it when a model is downloaded, and the app shows which
provider failed and why. Error bodies returned by a provider are never shown or
logged, since they can repeat the key.

Saving an OpenAI key in the app adds an `openai` provider (`https://api.openai.com/v1`,
model `whisper-1`, key in the keychain under `provider:openai`) and selects it, unless
another provider is already selected.

### Choosing the Report Provider

**Settings > Report Generation** lists the built-in providers (CLI tools, Ollama,
LM Studio, Anthropic API), then every entry of `reportProviders`, then Local Rules.
A provider from the file is saved in the `analysisProvider` setting as `report:<id>`
(for example `report:eden`). Its model is the `model` of the file: the app shows no
model picker for it. The report is built from the transcript only; screenshots are
not sent.

- `openai-compatible` providers receive the request at `<baseUrl>/chat/completions`.
- `eden-ai` providers receive it at `https://api.edenai.run/v3/chat/completions`, with a
  `model` such as `openai/gpt-4o`.

The app asks for a structured JSON answer and retries once without that option when the
provider refuses it (HTTP 400 or 422). The request times out after 3 minutes. When the
provider fails, or when the selected provider is no longer in the file, the report is
built with Local Rules and the session shows why.

### Report Profiles

A report profile holds what the model is told and how the report is written:

| Field | Meaning |
|---|---|
| `prompt` | The rules given to the model. Without it, the profile uses the rules of the default profile. |
| `reportProvider`, `model` | Picked when the profile is chosen to write a report again. Without them, the provider chosen at that moment is used. |
| `format` | `markdown`, or `json` to also write `feedback-report.json` with the structured analysis. |
| `language` | The language of the report, such as `fr`. The user's quotes stay in the language they spoke. |

The app always has a **Default** profile. Its rules are the ones the app has always
used, and it writes the report of every new session (with the provider chosen in
Report Generation). To change it, add a profile with the id `default`; remove that
entry, or click **Reset** in the app, to get the built-in one back:

```json
{ "id": "default", "name": "Default", "language": "fr", "format": "json" }
```

Whatever the rules say, the app asks the model for its JSON result format (the
categories, priorities and screenshot indexes the report is built from), so a
profile can change the content of the report but not break it.

`feedback-report.json` holds the profile, language, provider and model, and the
`analysis` returned by the model (summary, items, themes, positive notes). With
Local Rules there is no structured analysis: `analysis` is `null` and a note points
to `feedback-report.md`. Writing a report again with a markdown profile removes a
`feedback-report.json` left by an earlier run.

**Settings > Providers > Report Profiles** lists the profiles, Default first. From
there you can add, edit and remove a profile, and reset the default one. A new
profile starts with the rules of the default profile; left unchanged, they are not
copied to the file, so the profile keeps following the default one.

## Reset to Defaults

### Reset a Single Section

Each settings section has a reset button (circular arrow icon) that resets only that section to defaults.

### Reset All Settings

At the bottom of the Settings panel:
1. Click **Reset All to Defaults**
2. Confirm the action

This resets all settings but:
- Does NOT delete your sessions
- Does NOT remove your API key
- Does NOT affect your output directory contents

### Complete Reset

To completely reset markuprx:

1. Quit markuprx
2. Delete the config directory:
   - macOS: `rm -rf ~/Library/Application\ Support/markuprx`
   - Windows: Delete `%APPDATA%\markuprx`
   - Linux: `rm -rf ~/.config/markuprx`
3. Relaunch markuprx

## Import/Export Settings

### Export Settings

1. Go to Settings > Advanced > Settings Management
2. Click **Export**
3. Choose a location to save `markuprx-settings.json`

### Import Settings

1. Go to Settings > Advanced > Settings Management
2. Click **Import**
3. Select a previously exported settings file
4. Settings are applied immediately

**Note**: API keys are NOT included in exports for security reasons.
