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

const endpointEl = document.getElementById("endpoint");
const voiceEl = document.getElementById("voice");
const statusEl = document.getElementById("status");
const showPlayerButton = document.getElementById("showPlayer");
const playNowButton = document.getElementById("playNow");
const openOptionsButton = document.getElementById("openOptions");

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.className = isError ? "error" : "";
}

function normalizeBaseUrl(value) {
  return String(value || DEFAULT_SETTINGS.baseUrl).trim().replace(/\/+$/, "");
}

function normalizePath(value, fallback) {
  const path = String(value || fallback).trim();
  if (!path) return fallback;
  return path.startsWith("/") ? path : `/${path}`;
}

async function currentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) throw new Error("No active tab found.");
  return tab;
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

async function sendReaderCommand(type) {
  const tab = await currentTab();
  if (!isInjectableUrl(tab.url)) {
    throw new Error("Chrome does not allow extensions to run on this page. Try a normal http, https, or file page.");
  }

  try {
    return await sendTabMessage(tab.id, { type });
  } catch (firstError) {
    await injectContent(tab.id);
    return sendTabMessage(tab.id, { type });
  }
}

async function loadSettings() {
  const settings = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  const base = normalizeBaseUrl(settings.baseUrl);
  const speechPath = normalizePath(settings.speechPath, DEFAULT_SETTINGS.speechPath);
  endpointEl.textContent = `${base}${speechPath}`;
  voiceEl.textContent = settings.voice || settings.manualVoice || "Not selected";
}

showPlayerButton.addEventListener("click", async () => {
  try {
    setStatus("Showing player...");
    const response = await sendReaderCommand("Y_TTS_SHOW_PLAYER");
    if (!response || !response.ok) throw new Error(response && response.error ? response.error : "Could not show player.");
    setStatus("Player enabled.");
  } catch (error) {
    setStatus(error.message || String(error), true);
  }
});

playNowButton.addEventListener("click", async () => {
  try {
    setStatus("Starting playback...");
    const response = await sendReaderCommand("Y_TTS_PLAY");
    if (!response || !response.ok) throw new Error(response && response.error ? response.error : "Could not start playback.");
    setStatus("Playback started.");
  } catch (error) {
    setStatus(error.message || String(error), true);
  }
});

openOptionsButton.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

loadSettings().catch((error) => setStatus(`Could not load settings: ${error.message || String(error)}`, true));
