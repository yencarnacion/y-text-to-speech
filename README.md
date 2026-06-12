# Y-text-to-speech

Y-text-to-speech is a Chrome Manifest V3 extension that reads text from web pages through an OpenAI-compatible text-to-speech server that you control. By default it sends text to a local-network endpoint:

```text
http://10.17.17.99:9084
```

It does not include analytics, tracking, external scripts, or CDN dependencies. If you choose the OpenAI preset, page text is sent to OpenAI's API endpoint using the API key you provide.

## Folder Structure

```text
y-text-to-speech/
├── manifest.json
├── background.js
├── contentScript.js
├── contentStyles.css
├── options.html
├── options.js
├── popup.html
├── popup.js
└── README.md
```

## Features

- Reads selected text first when text is selected on the page.
- Adds a right-click context menu item for selected text.
- Starts near the current viewport when no text is selected.
- Adds small play buttons to readable paragraphs and headings when the player is enabled.
- Sends one text chunk at a time to the configured TTS server.
- Starts generating the next chunk while the current chunk is playing.
- Plays returned audio in the browser.
- Floating on-page controls for play, pause, stop, previous chunk, next chunk, speed down, and speed up.
- Configurable base URL, speech endpoint path, voices endpoint path, model, voice, response format, playback speed, and optional API key.
- One-click OpenAI endpoint preset using `https://api.openai.com/v1/audio/speech`.
- Built-in OpenAI TTS voices: `alloy`, `echo`, `fable`, `onyx`, `nova`, and `shimmer`.
- Flexible voice parsing for common voice endpoint formats.
- Chunk-level paragraph highlighting when possible.
- Retries transient speech generation failures such as HTTP 500 before surfacing an error.

## Installation

1. Open Chrome.
2. Go to `chrome://extensions`.
3. Enable `Developer mode`.
4. Click `Load unpacked`.
5. Select this extension folder.

## Configuration

1. Open the extension options page.
2. Confirm the base endpoint, usually `http://10.17.17.99:9084`.
3. Confirm the speech path, usually `/v1/audio/speech`.
4. Confirm the voices path, usually `/v1/audio/voices`.
5. Click `Fetch voices`.
6. Select a voice, or type a manual voice name if the voice endpoint is unavailable.
7. Set the model, response format, default speed, and optional API key.
8. Click `Save`.
9. Use `Test` to generate and play a short test phrase.

## OpenAI Endpoint

To use OpenAI's hosted TTS endpoint:

1. Open the extension options page.
2. Click `Use OpenAI endpoint`.
3. Enter your OpenAI API key.
4. Choose one of `alloy`, `echo`, `fable`, `onyx`, `nova`, or `shimmer`.
5. Click `Save`.
6. Click `Test`.

The preset uses:

```text
https://api.openai.com/v1/audio/speech
```

The extension sends the API key as a bearer token only when the API key field is filled in.

## Usage

1. Open a normal web page.
2. Click the Y-text-to-speech extension icon.
3. Click `Enable player`.
4. Select text, scroll to the part of the page where reading should begin, or click a small play button beside a paragraph.
5. Press `Play` in the floating player.

The player appears in the lower-right corner of the page. It can pause, resume, stop, move backward or forward by chunk, and adjust speed. Speed changes are saved for future use.

You can also select text on a page, right-click it, and choose `Read selected text with Y TTS`. This starts playback from the selected text without opening the popup first.

## OpenAI-Compatible Speech Request

The extension sends JSON like this to the configured speech endpoint:

```json
{
  "model": "tts-1",
  "voice": "selected_voice_here",
  "input": "text to speak here",
  "response_format": "wav",
  "speed": 1.0
}
```

If an API key is configured, the request includes:

```text
Authorization: Bearer <api key>
```

## Voice Endpoint Formats

The extension accepts common voice responses such as:

```json
{ "data": [{ "id": "voice1", "name": "Voice 1" }] }
```

```json
["voice1", "voice2"]
```

```json
{ "voices": ["voice1", "voice2"] }
```

```json
{ "voices": [{ "id": "voice1", "label": "Voice 1" }] }
```

If fetching voices fails, type the voice manually in options and save.

## Troubleshooting

### Verify the TTS server is running

Open the server in a browser or use curl:

```bash
curl -v http://10.17.17.99:9084/v1/audio/voices
```

### Test the voices endpoint

```bash
curl -s http://10.17.17.99:9084/v1/audio/voices
```

The response should be JSON containing a list of voices.

### Test the speech endpoint

```bash
curl -L -o test.wav \
  -H "Content-Type: application/json" \
  -d '{"model":"tts-1","voice":"voice1","input":"This is a test of Y text to speech.","response_format":"wav","speed":1.0}' \
  http://10.17.17.99:9084/v1/audio/speech
```

Replace `voice1` with a voice your server supports, then play `test.wav`.

### Test the OpenAI speech endpoint

```bash
curl -L -o openai-test.wav \
  -H "Authorization: Bearer $OPENAI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"tts-1","voice":"alloy","input":"This is a test of Y text to speech.","response_format":"wav","speed":1.0}' \
  https://api.openai.com/v1/audio/speech
```

### CORS or host permission issues

The extension routes API requests through the Manifest V3 background service worker. This avoids most page-level CORS problems. The manifest includes host permissions for the default endpoint plus general `http` and `https` endpoints so user-configured servers can work.

If requests still fail:

- Confirm the configured base URL and endpoint paths are correct.
- Confirm the server is reachable from the machine running Chrome.
- Reload the extension from `chrome://extensions`.
- Check the extension service worker console for detailed errors.

### Chrome internal pages

Chrome does not allow extensions to inject content scripts into pages such as `chrome://extensions`, `chrome://settings`, or the Chrome Web Store. Use the extension on normal `http`, `https`, or allowed `file` pages.

## Privacy

Page text is sent only to the endpoint configured in the options page. The default endpoint is a local-network server. If you switch to the OpenAI preset, page text is sent to `https://api.openai.com/v1/audio/speech`. You control where text is sent by changing the endpoint.
