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

const CONTEXT_MENU_READ_SELECTION = "y-tts-read-selection";

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_READ_SELECTION,
      title: "Read selected text with Y TTS",
      contexts: ["selection"],
      documentUrlPatterns: ["http://*/*", "https://*/*", "file:///*"]
    });
  });
});

function normalizeBaseUrl(value) {
  return String(value || DEFAULT_SETTINGS.baseUrl).trim().replace(/\/+$/, "");
}

function normalizePath(value, fallback) {
  const path = String(value || fallback).trim();
  if (!path) return fallback;
  return path.startsWith("/") ? path : `/${path}`;
}

function buildUrl(baseUrl, path) {
  return `${normalizeBaseUrl(baseUrl)}${normalizePath(path, "")}`;
}

function isInjectableUrl(url) {
  return /^(https?:|file:)/.test(url || "");
}

function sendTabMessage(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(response);
    });
  });
}

async function injectContent(tabId) {
  await chrome.scripting.insertCSS({ target: { tabId }, files: ["contentStyles.css"] });
  await chrome.scripting.executeScript({ target: { tabId }, files: ["contentScript.js"] });
}

async function sendTabMessageWithInjection(tab, message) {
  if (!tab || !tab.id || !isInjectableUrl(tab.url)) return;

  try {
    await sendTabMessage(tab.id, message);
  } catch (error) {
    await injectContent(tab.id);
    await sendTabMessage(tab.id, message);
  }
}

async function getSettings() {
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}

function authHeaders(settings) {
  const headers = {};
  if (settings.apiKey && settings.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
  }
  return headers;
}

function displayNameForVoice(voice) {
  if (typeof voice === "string") return voice;
  if (!voice || typeof voice !== "object") return "";
  return voice.name || voice.label || voice.display_name || voice.id || voice.voice || voice.value || "";
}

function idForVoice(voice) {
  if (typeof voice === "string") return voice;
  if (!voice || typeof voice !== "object") return "";
  return voice.id || voice.voice || voice.value || voice.name || voice.label || "";
}

function normalizeVoices(payload) {
  let raw = payload;

  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    if (Array.isArray(payload.data)) raw = payload.data;
    else if (Array.isArray(payload.voices)) raw = payload.voices;
    else if (Array.isArray(payload.items)) raw = payload.items;
    else if (Array.isArray(payload.results)) raw = payload.results;
  }

  if (!Array.isArray(raw)) return [];

  const seen = new Set();
  return raw
    .map((voice) => {
      const id = String(idForVoice(voice) || "").trim();
      const label = String(displayNameForVoice(voice) || id).trim();
      return id ? { id, label: label || id } : null;
    })
    .filter((voice) => {
      if (!voice || seen.has(voice.id)) return false;
      seen.add(voice.id);
      return true;
    });
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";

  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function shouldRetrySpeech(error) {
  if (!error) return false;
  if (error.retryable) return true;
  return /network|failed to fetch|load failed|temporarily|timeout/i.test(error.message || "");
}

async function fetchVoices(settings) {
  const url = buildUrl(settings.baseUrl, settings.voicesPath);
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      ...authHeaders(settings)
    }
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Voices request failed with HTTP ${response.status}: ${text.slice(0, 200)}`);
  }

  let payload;
  try {
    payload = text ? JSON.parse(text) : [];
  } catch (error) {
    throw new Error(`Voices endpoint did not return valid JSON: ${error.message}`);
  }

  return normalizeVoices(payload);
}

async function fetchSpeechOnce(settings, input, overrides = {}) {
  const voice = overrides.voice || settings.voice || settings.manualVoice;
  if (!voice) throw new Error("No voice selected. Open options and select or type a voice name.");

  const speed = Number(overrides.speed || settings.speed || DEFAULT_SETTINGS.speed);
  const url = buildUrl(settings.baseUrl, settings.speechPath);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "audio/*,application/octet-stream",
      ...authHeaders(settings)
    },
    body: JSON.stringify({
      model: settings.model || DEFAULT_SETTINGS.model,
      voice,
      input,
      response_format: settings.responseFormat || DEFAULT_SETTINGS.responseFormat,
      speed: Number.isFinite(speed) && speed > 0 ? speed : DEFAULT_SETTINGS.speed
    })
  });

  const contentType = response.headers.get("content-type") || "application/octet-stream";
  if (!response.ok) {
    const text = await response.text();
    const error = new Error(`Speech request failed with HTTP ${response.status}: ${text.slice(0, 240)}`);
    error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    throw error;
  }

  if (/application\/json|text\//i.test(contentType)) {
    const text = await response.text();
    throw new Error(`Speech endpoint returned ${contentType} instead of audio: ${text.slice(0, 240)}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  if (!arrayBuffer.byteLength) throw new Error("Speech endpoint returned an empty audio response.");
  return { audioBase64: arrayBufferToBase64(arrayBuffer), contentType };
}

async function fetchSpeech(settings, input, overrides = {}) {
  const attempts = 3;
  let lastError;
  let completedAttempts = 0;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    completedAttempts = attempt;
    try {
      return await fetchSpeechOnce(settings, input, overrides);
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !shouldRetrySpeech(error)) break;
      await delay(350 * attempt);
    }
  }

  throw new Error(
    `Speech request failed after ${completedAttempts} attempt${completedAttempts === 1 ? "" : "s"}. ${lastError ? lastError.message : "Unknown error"}`
  );
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_READ_SELECTION) return;

  const text = String(info.selectionText || "").trim();
  if (!text) return;

  sendTabMessageWithInjection(tab, {
    type: "Y_TTS_PLAY_TEXT",
    text
  }).catch(() => {
    // The page may have navigated or may not allow content scripts.
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  (async () => {
    try {
      const settings = { ...(await getSettings()), ...(message.settings || {}) };

      if (message.type === "Y_TTS_GET_SETTINGS") {
        sendResponse({ ok: true, settings });
        return;
      }

      if (message.type === "Y_TTS_FETCH_VOICES") {
        const voices = await fetchVoices(settings);
        sendResponse({ ok: true, voices });
        return;
      }

      if (message.type === "Y_TTS_SPEAK") {
        const input = String(message.input || "").trim();
        if (!input) throw new Error("Cannot generate speech for empty text.");
        const audio = await fetchSpeech(settings, input, message.overrides || {});
        sendResponse({ ok: true, ...audio });
        return;
      }

      sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
    } catch (error) {
      sendResponse({ ok: false, error: error.message || String(error) });
    }
  })();

  return true;
});
