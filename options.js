const DEFAULT_SETTINGS = {
  baseUrl: "http://10.17.17.99:9084",
  speechPath: "/v1/audio/speech",
  voicesPath: "/v1/audio/voices",
  model: "tts-1",
  voice: "",
  manualVoice: "",
  speed: 1.0,
  responseFormat: "wav",
  apiKey: ""
};

const OPENAI_TTS_SETTINGS = {
  baseUrl: "https://api.openai.com",
  speechPath: "/v1/audio/speech",
  voicesPath: "/v1/audio/voices",
  model: "tts-1",
  voice: "alloy",
  responseFormat: "wav"
};

const OPENAI_VOICES = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"].map((voice) => ({
  id: voice,
  label: voice
}));

const elements = {
  baseUrl: document.getElementById("baseUrl"),
  speechPath: document.getElementById("speechPath"),
  voicesPath: document.getElementById("voicesPath"),
  model: document.getElementById("model"),
  responseFormat: document.getElementById("responseFormat"),
  apiKey: document.getElementById("apiKey"),
  speed: document.getElementById("speed"),
  voice: document.getElementById("voice"),
  manualVoice: document.getElementById("manualVoice"),
  message: document.getElementById("message"),
  useOpenAI: document.getElementById("useOpenAI"),
  fetchVoices: document.getElementById("fetchVoices"),
  save: document.getElementById("save"),
  test: document.getElementById("test"),
  reset: document.getElementById("reset")
};

let availableVoices = [];
let testAudioUrl = "";

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(response);
    });
  });
}

function setMessage(text, kind = "") {
  elements.message.textContent = text;
  elements.message.className = kind;
}

function base64ToBlob(base64, contentType) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: contentType || "application/octet-stream" });
}

function normalizeBaseUrl(value) {
  return String(value || DEFAULT_SETTINGS.baseUrl).trim().replace(/\/+$/, "");
}

function normalizePath(value, fallback) {
  const path = String(value || fallback).trim();
  if (!path) return fallback;
  return path.startsWith("/") ? path : `/${path}`;
}

function isOpenAIBaseUrl(value) {
  try {
    return new URL(normalizeBaseUrl(value)).hostname === "api.openai.com";
  } catch (error) {
    return false;
  }
}

function validateSettings(settings) {
  try {
    const url = new URL(settings.baseUrl);
    if (!/^https?:$/.test(url.protocol)) throw new Error("Base API URL must start with http:// or https://.");
  } catch (error) {
    throw new Error(`Invalid base API URL: ${error.message}`);
  }

  if (!settings.speechPath.startsWith("/")) throw new Error("Speech endpoint path must start with /.");
  if (!settings.voicesPath.startsWith("/")) throw new Error("Voices endpoint path must start with /.");
  if (!settings.model) throw new Error("Model is required.");
  if (!settings.responseFormat) throw new Error("Response format is required.");
  if (!Number.isFinite(settings.speed) || settings.speed < 0.5 || settings.speed > 2.5) {
    throw new Error("Default speed must be between 0.5 and 2.5.");
  }
}

function formToSettings() {
  const settings = {
    baseUrl: normalizeBaseUrl(elements.baseUrl.value),
    speechPath: normalizePath(elements.speechPath.value, DEFAULT_SETTINGS.speechPath),
    voicesPath: normalizePath(elements.voicesPath.value, DEFAULT_SETTINGS.voicesPath),
    model: elements.model.value.trim() || DEFAULT_SETTINGS.model,
    voice: elements.voice.value || "",
    manualVoice: elements.manualVoice.value.trim(),
    speed: Number(elements.speed.value || DEFAULT_SETTINGS.speed),
    responseFormat: elements.responseFormat.value || DEFAULT_SETTINGS.responseFormat,
    apiKey: elements.apiKey.value.trim()
  };
  validateSettings(settings);
  return settings;
}

function populateVoiceSelect(voices, selectedVoice = "") {
  availableVoices = Array.isArray(voices) ? voices : [];
  elements.voice.textContent = "";

  const empty = document.createElement("option");
  empty.value = "";
  empty.textContent = "No dropdown voice selected";
  elements.voice.appendChild(empty);

  for (const voice of availableVoices) {
    const option = document.createElement("option");
    option.value = voice.id;
    option.textContent = voice.label && voice.label !== voice.id ? `${voice.label} (${voice.id})` : voice.id;
    elements.voice.appendChild(option);
  }

  if (selectedVoice && !availableVoices.some((voice) => voice.id === selectedVoice)) {
    const option = document.createElement("option");
    option.value = selectedVoice;
    option.textContent = selectedVoice;
    elements.voice.appendChild(option);
  }

  elements.voice.value = selectedVoice || "";
}

function settingsToForm(settings) {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  elements.baseUrl.value = merged.baseUrl;
  elements.speechPath.value = merged.speechPath;
  elements.voicesPath.value = merged.voicesPath;
  elements.model.value = merged.model;
  elements.responseFormat.value = merged.responseFormat;
  elements.apiKey.value = merged.apiKey;
  elements.speed.value = merged.speed;
  elements.manualVoice.value = merged.manualVoice || "";
  populateVoiceSelect(availableVoices, merged.voice);
}

async function loadSettings() {
  const settings = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  const voicesResult = await chrome.storage.local.get({ availableVoices: [] });
  availableVoices = voicesResult.availableVoices || [];
  if (!availableVoices.length && isOpenAIBaseUrl(settings.baseUrl)) {
    availableVoices = OPENAI_VOICES;
  }
  settingsToForm(settings);
}

async function saveSettings(showSuccess = true) {
  const settings = formToSettings();
  await chrome.storage.sync.set(settings);
  await chrome.storage.local.set({ availableVoices });
  if (showSuccess) setMessage("Settings saved.", "success");
  return settings;
}

async function fetchVoices() {
  try {
    setMessage("Loading voice list...");
    const settings = formToSettings();
    if (isOpenAIBaseUrl(settings.baseUrl)) {
      populateVoiceSelect(OPENAI_VOICES, settings.voice || OPENAI_TTS_SETTINGS.voice);
      await chrome.storage.local.set({ availableVoices });
      setMessage("Loaded built-in OpenAI TTS voices.", "success");
      return;
    }

    const response = await sendMessage({ type: "Y_TTS_FETCH_VOICES", settings });
    if (!response || !response.ok) {
      throw new Error(response && response.error ? response.error : "Voices request failed.");
    }

    populateVoiceSelect(response.voices || [], settings.voice);
    await chrome.storage.local.set({ availableVoices });
    if (!availableVoices.length) {
      setMessage("Voices endpoint worked, but no voices were found. Type a manual voice name if your server requires one.", "error");
    } else {
      setMessage(`Loaded ${availableVoices.length} voice${availableVoices.length === 1 ? "" : "s"}.`, "success");
    }
  } catch (error) {
    setMessage(`Voice fetch failed: ${error.message || String(error)}. You can type a manual voice name and save.`, "error");
  }
}

async function useOpenAIEndpoint() {
  const speed = Number(elements.speed.value || DEFAULT_SETTINGS.speed);
  const next = {
    ...DEFAULT_SETTINGS,
    ...OPENAI_TTS_SETTINGS,
    apiKey: elements.apiKey.value.trim(),
    speed: Number.isFinite(speed) ? speed : DEFAULT_SETTINGS.speed,
    manualVoice: ""
  };

  availableVoices = OPENAI_VOICES;
  settingsToForm(next);
  await chrome.storage.local.set({ availableVoices });
  setMessage("OpenAI endpoint preset loaded. Enter an API key, then save or test.", "success");
}

async function resetDefaults() {
  availableVoices = [];
  await chrome.storage.sync.set(DEFAULT_SETTINGS);
  await chrome.storage.local.set({ availableVoices });
  settingsToForm(DEFAULT_SETTINGS);
  setMessage("Defaults restored.", "success");
}

async function testSpeech() {
  try {
    const settings = await saveSettings(false);
    const voice = settings.voice || settings.manualVoice;
    if (!voice) throw new Error("Select a voice or type a manual voice before testing.");
    setMessage("Generating test audio...");
    const response = await sendMessage({
      type: "Y_TTS_SPEAK",
      settings,
      input: "This is a test of Y text to speech.",
      overrides: { voice, speed: settings.speed }
    });

    if (!response || !response.ok) throw new Error(response && response.error ? response.error : "Speech request failed.");
    if (testAudioUrl) URL.revokeObjectURL(testAudioUrl);
    if (!response.audioBase64) throw new Error("Speech endpoint did not return audio data.");
    const blob = base64ToBlob(response.audioBase64, response.contentType || `audio/${settings.responseFormat}`);
    testAudioUrl = URL.createObjectURL(blob);
    const audio = new Audio(testAudioUrl);
    audio.playbackRate = settings.speed;
    await audio.play();
    setMessage("Test audio is playing.", "success");
  } catch (error) {
    setMessage(`Test failed: ${error.message || String(error)}`, "error");
  }
}

elements.useOpenAI.addEventListener("click", () => {
  useOpenAIEndpoint().catch((error) => setMessage(error.message || String(error), "error"));
});
elements.fetchVoices.addEventListener("click", fetchVoices);
elements.save.addEventListener("click", () => saveSettings().catch((error) => setMessage(error.message || String(error), "error")));
elements.reset.addEventListener("click", resetDefaults);
elements.test.addEventListener("click", testSpeech);

loadSettings().catch((error) => setMessage(`Could not load settings: ${error.message || String(error)}`, "error"));
