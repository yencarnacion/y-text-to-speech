(() => {
  if (window.__yTtsContentScriptLoaded) return;
  window.__yTtsContentScriptLoaded = true;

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

  const CHUNK_MAX_LENGTH = 700;
  const CHUNK_TARGET_LENGTH = 420;

  const state = {
    settings: { ...DEFAULT_SETTINGS },
    chunks: [],
    currentIndex: 0,
    audio: null,
    audioUrl: "",
    audioCache: new Map(),
    prefetches: new Map(),
    isPlaying: false,
    isPaused: false,
    isStopped: true,
    generationToken: 0,
    sessionToken: 0,
    highlightedElement: null,
    inlineButtonsAdded: false,
    root: null,
    statusEl: null,
    speedEl: null,
    voiceEl: null,
    positionEl: null
  };

  const BLOCK_SELECTOR = [
    "article p",
    "article li",
    "article blockquote",
    "article h1",
    "article h2",
    "article h3",
    "main p",
    "main li",
    "main blockquote",
    "main h1",
    "main h2",
    "main h3",
    "p",
    "li",
    "blockquote",
    "h1",
    "h2",
    "h3"
  ].join(",");

  const SKIP_ANCESTOR_SELECTOR = [
    "nav",
    "header",
    "footer",
    "aside",
    "script",
    "style",
    "noscript",
    "button",
    "select",
    "textarea",
    "input",
    "form",
    "[hidden]",
    "[aria-hidden='true']",
    "[role='navigation']",
    "[role='banner']",
    "[role='contentinfo']",
    "[role='complementary']",
    ".ad",
    ".ads",
    ".advertisement",
    ".sidebar",
    ".menu",
    ".nav",
    ".navbar"
  ].join(",");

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

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function cleanText(text) {
    return String(text || "")
      .replace(/\s+/g, " ")
      .replace(/\u00a0/g, " ")
      .trim();
  }

  function textFromElement(element) {
    if (!element) return "";
    const clone = element.cloneNode(true);
    clone.querySelectorAll(".y-tts-inline-play").forEach((button) => button.remove());
    return cleanText(clone.innerText || clone.textContent);
  }

  function base64ToBlob(base64, contentType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return new Blob([bytes], { type: contentType || "application/octet-stream" });
  }

  function isVisibleElement(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
    if (element.closest("#y-tts-player")) return false;
    if (element.closest(SKIP_ANCESTOR_SELECTOR)) return false;
    const style = window.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isMostlyInViewport(element) {
    const rect = element.getBoundingClientRect();
    const viewHeight = window.innerHeight || document.documentElement.clientHeight;
    return rect.bottom > 0 && rect.top < viewHeight;
  }

  function distanceFromViewport(element) {
    const rect = element.getBoundingClientRect();
    if (rect.bottom < 0) return Math.abs(rect.bottom);
    if (rect.top > window.innerHeight) return rect.top - window.innerHeight;
    return Math.abs(rect.top);
  }

  function selectedTextChunk() {
    const selection = window.getSelection();
    const text = cleanText(selection ? selection.toString() : "");
    if (text.length < 2) return null;

    let element = null;
    if (selection && selection.rangeCount) {
      const node = selection.getRangeAt(0).startContainer;
      element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      element = element ? element.closest("p, li, blockquote, h1, h2, h3, article, main, section, div") : null;
    }

    return { text, element };
  }

  function collectReadableBlocks() {
    const elements = Array.from(document.querySelectorAll(BLOCK_SELECTOR));
    const blocks = [];
    const seenText = new Set();

    for (const element of elements) {
      if (!isVisibleElement(element)) continue;
      const text = textFromElement(element);
      if (text.length < 24) continue;
      if (text.length < 80 && /^(share|subscribe|sign in|log in|menu|advertisement)$/i.test(text)) continue;
      const duplicateKey = text.toLowerCase();
      if (seenText.has(duplicateKey)) continue;
      seenText.add(duplicateKey);
      blocks.push({ text, element });
    }

    return blocks;
  }

  function chunkText(text, element, maxLength = CHUNK_MAX_LENGTH) {
    const cleaned = cleanText(text);
    if (!cleaned) return [];
    if (cleaned.length <= maxLength) return [{ text: cleaned, element }];

    const sentences = cleaned.match(/[^.!?;:]+[.!?;:]+["')\]]*|[^.!?;:]+$/g) || [cleaned];
    const chunks = [];
    let current = "";

    for (const sentence of sentences.map(cleanText).filter(Boolean)) {
      if (!current) {
        current = sentence;
      } else if (current.length < CHUNK_TARGET_LENGTH && (current + " " + sentence).length <= maxLength) {
        current += " " + sentence;
      } else {
        chunks.push({ text: current, element });
        current = sentence;
      }

      while (current.length > maxLength) {
        chunks.push({ text: current.slice(0, maxLength), element });
        current = current.slice(maxLength).trim();
      }
    }

    if (current) chunks.push({ text: current, element });
    return chunks;
  }

  function chunksFromBlocks(blocks) {
    return blocks.flatMap((block) => chunkText(block.text, block.element));
  }

  function resetGeneratedAudioCache() {
    state.audioCache.clear();
    state.prefetches.clear();
  }

  function setChunksForPlayback(chunks) {
    state.sessionToken += 1;
    resetGeneratedAudioCache();
    state.chunks = chunks;
    state.currentIndex = 0;
  }

  function prepareChunks() {
    const selected = selectedTextChunk();
    if (selected) {
      setChunksForPlayback(chunkText(selected.text, selected.element));
      return;
    }

    const blocks = collectReadableBlocks();
    if (!blocks.length) {
      setChunksForPlayback([]);
      return;
    }

    blocks.sort((a, b) => {
      const ra = a.element.getBoundingClientRect();
      const rb = b.element.getBoundingClientRect();
      return ra.top + window.scrollY - (rb.top + window.scrollY);
    });

    let startBlockIndex = blocks.findIndex((block) => isMostlyInViewport(block.element));
    if (startBlockIndex < 0) {
      let bestDistance = Infinity;
      for (let i = 0; i < blocks.length; i += 1) {
        const distance = distanceFromViewport(blocks[i].element);
        if (distance < bestDistance) {
          bestDistance = distance;
          startBlockIndex = i;
        }
      }
    }

    const orderedBlocks = blocks.slice(Math.max(0, startBlockIndex));
    setChunksForPlayback(chunksFromBlocks(orderedBlocks));
  }

  function createButton(label, title, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "y-tts-button";
    button.textContent = label;
    button.title = title;
    button.setAttribute("aria-label", title);
    button.addEventListener("click", onClick);
    return button;
  }

  function ensurePlayer() {
    if (state.root && document.documentElement.contains(state.root)) {
      addInlinePlayButtons();
      return;
    }

    const root = document.createElement("section");
    root.id = "y-tts-player";
    root.setAttribute("aria-live", "polite");
    root.innerHTML = `
      <div class="y-tts-header">
        <strong>Y TTS</strong>
        <button type="button" class="y-tts-close" title="Hide player" aria-label="Hide player">x</button>
      </div>
      <div class="y-tts-controls"></div>
      <div class="y-tts-meta">
        <span class="y-tts-speed"></span>
        <span class="y-tts-position"></span>
      </div>
      <div class="y-tts-voice"></div>
      <div class="y-tts-status">Idle</div>
    `;

    const controls = root.querySelector(".y-tts-controls");
    controls.append(
      createButton("Play", "Play", () => startPlayback()),
      createButton("Pause", "Pause or resume", () => togglePause()),
      createButton("Stop", "Stop", () => stopPlayback("Stopped")),
      createButton("Back", "Previous chunk", () => previousChunk()),
      createButton("Next", "Next chunk", () => nextChunk()),
      createButton("- Speed", "Slow down", () => changeSpeed(-0.1)),
      createButton("+ Speed", "Speed up", () => changeSpeed(0.1))
    );

    root.querySelector(".y-tts-close").addEventListener("click", () => {
      stopPlayback("Stopped");
      root.remove();
      removeInlinePlayButtons();
    });

    document.documentElement.appendChild(root);
    state.root = root;
    state.statusEl = root.querySelector(".y-tts-status");
    state.speedEl = root.querySelector(".y-tts-speed");
    state.voiceEl = root.querySelector(".y-tts-voice");
    state.positionEl = root.querySelector(".y-tts-position");
    updateMeta();
    addInlinePlayButtons();
  }

  function addInlinePlayButtons() {
    const blocks = collectReadableBlocks();

    for (const block of blocks) {
      if (block.element.querySelector(":scope > .y-tts-inline-play")) continue;

      const button = document.createElement("button");
      button.type = "button";
      button.className = "y-tts-inline-play";
      button.textContent = "▶";
      button.title = "Read from here with Y TTS";
      button.setAttribute("aria-label", "Read from here with Y TTS");
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        startPlaybackFromElement(block.element);
      });

      block.element.insertBefore(button, block.element.firstChild);
    }

    state.inlineButtonsAdded = true;
  }

  function removeInlinePlayButtons() {
    document.querySelectorAll(".y-tts-inline-play").forEach((button) => button.remove());
    state.inlineButtonsAdded = false;
  }

  function updateMeta() {
    const voice = state.settings.voice || state.settings.manualVoice || "No voice selected";
    if (state.speedEl) state.speedEl.textContent = `Speed ${Number(state.settings.speed || 1).toFixed(1)}x`;
    if (state.voiceEl) state.voiceEl.textContent = `Voice: ${voice}`;
    if (state.positionEl) {
      state.positionEl.textContent = state.chunks.length
        ? `${state.currentIndex + 1} / ${state.chunks.length}`
        : "0 / 0";
    }
  }

  function setStatus(text) {
    ensurePlayer();
    state.statusEl.textContent = text;
  }

  function clearAudio() {
    if (state.audio) {
      state.audio.pause();
      state.audio.src = "";
      state.audio.onended = null;
      state.audio.onerror = null;
      state.audio = null;
    }
    if (state.audioUrl) {
      URL.revokeObjectURL(state.audioUrl);
      state.audioUrl = "";
    }
  }

  async function requestSpeechForIndex(index, sessionToken) {
    if (sessionToken !== state.sessionToken) throw new Error("Playback changed before audio was ready.");
    if (state.audioCache.has(index)) return state.audioCache.get(index);
    if (state.prefetches.has(index)) return state.prefetches.get(index);

    const chunk = state.chunks[index];
    if (!chunk) throw new Error("No text chunk found.");

    const request = sendMessage({
      type: "Y_TTS_SPEAK",
      input: chunk.text,
      overrides: {
        speed: state.settings.speed,
        voice: state.settings.voice || state.settings.manualVoice
      }
    })
      .then((response) => {
        if (sessionToken !== state.sessionToken) throw new Error("Playback changed before audio was ready.");
        if (!response || !response.ok) throw new Error(response && response.error ? response.error : "Speech request failed.");
        if (!response.audioBase64) throw new Error("Speech endpoint did not return audio data.");

        const blob = base64ToBlob(
          response.audioBase64,
          response.contentType || `audio/${state.settings.responseFormat || "wav"}`
        );
        state.audioCache.set(index, blob);
        return blob;
      })
      .finally(() => {
        state.prefetches.delete(index);
      });

    state.prefetches.set(index, request);
    return request;
  }

  function prefetchNextChunk(sessionToken) {
    const nextIndex = state.currentIndex + 1;
    if (state.isStopped || nextIndex >= state.chunks.length) return;
    if (state.audioCache.has(nextIndex) || state.prefetches.has(nextIndex)) return;

    requestSpeechForIndex(nextIndex, sessionToken).catch(() => {
      // Prefetch failures are retried when the chunk becomes current.
    });
  }

  function clearHighlight() {
    if (state.highlightedElement) {
      state.highlightedElement.classList.remove("y-tts-highlight");
      state.highlightedElement = null;
    }
  }

  function highlightCurrentChunk() {
    clearHighlight();
    const chunk = state.chunks[state.currentIndex];
    if (!chunk || !chunk.element || !document.documentElement.contains(chunk.element)) return;
    chunk.element.classList.add("y-tts-highlight");
    state.highlightedElement = chunk.element;
    chunk.element.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function loadSettings() {
    const response = await sendMessage({ type: "Y_TTS_GET_SETTINGS" });
    if (!response || !response.ok) throw new Error(response && response.error ? response.error : "Could not load settings.");
    state.settings = { ...DEFAULT_SETTINGS, ...response.settings };
    state.settings.speed = Number(state.settings.speed) || DEFAULT_SETTINGS.speed;
    updateMeta();
  }

  async function startPlayback() {
    try {
      ensurePlayer();
      await loadSettings();

      if (state.audio && state.isPaused) {
        await resumePlayback();
        return;
      }

      if (!state.chunks.length || state.isStopped) {
        setStatus("Preparing text");
        prepareChunks();
      }

      if (!state.chunks.length) {
        setStatus("Error: Current page has no readable text");
        return;
      }

      state.isStopped = false;
      state.isPaused = false;
      await playCurrentChunk();
    } catch (error) {
      setStatus(`Error: ${error.message || String(error)}`);
    }
  }

  async function startPlaybackWithChunks(chunks, emptyMessage) {
    try {
      ensurePlayer();
      await loadSettings();
      setChunksForPlayback(chunks);

      if (!state.chunks.length) {
        setStatus(`Error: ${emptyMessage}`);
        return;
      }

      state.isStopped = false;
      state.isPaused = false;
      await playCurrentChunk();
    } catch (error) {
      setStatus(`Error: ${error.message || String(error)}`);
    }
  }

  async function startPlaybackFromText(text) {
    const cleaned = cleanText(text);
    const selected = selectedTextChunk();
    const element = selected && selected.text === cleaned ? selected.element : null;
    await startPlaybackWithChunks(
      chunkText(cleaned, element),
      "No selected text was available to read"
    );
  }

  async function startPlaybackFromElement(element) {
    const blocks = collectReadableBlocks();
    blocks.sort((a, b) => {
      const ra = a.element.getBoundingClientRect();
      const rb = b.element.getBoundingClientRect();
      return ra.top + window.scrollY - (rb.top + window.scrollY);
    });

    const startIndex = blocks.findIndex((block) => block.element === element);
    const selectedBlocks = startIndex >= 0
      ? blocks.slice(startIndex)
      : [{ text: textFromElement(element), element }];

    await startPlaybackWithChunks(
      chunksFromBlocks(selectedBlocks),
      "This section has no readable text"
    );
  }

  async function playCurrentChunk() {
    if (state.isStopped) return;
    const chunk = state.chunks[state.currentIndex];
    if (!chunk) {
      stopPlayback("Stopped");
      return;
    }

    const token = ++state.generationToken;
    const sessionToken = state.sessionToken;
    clearAudio();
    highlightCurrentChunk();
    updateMeta();
    setStatus("Generating audio");

    try {
      const blob = await requestSpeechForIndex(state.currentIndex, sessionToken);
      if (token !== state.generationToken || state.isStopped) return;

      state.audioUrl = URL.createObjectURL(blob);
      state.audio = new Audio(state.audioUrl);
      state.audio.playbackRate = Number(state.settings.speed) || 1;
      state.audio.onended = () => {
        if (state.isStopped || state.isPaused) return;
        if (state.currentIndex < state.chunks.length - 1) {
          state.currentIndex += 1;
          playCurrentChunk();
        } else {
          stopPlayback("Stopped");
        }
      };
      state.audio.onerror = () => setStatus("Error: Browser could not play the returned audio");

      setStatus("Playing");
      state.isPlaying = true;
      await state.audio.play();
      prefetchNextChunk(sessionToken);
    } catch (error) {
      setStatus(`Error: ${error.message || String(error)}`);
      state.isPlaying = false;
    }
  }

  async function resumePlayback() {
    if (!state.audio) {
      await playCurrentChunk();
      return;
    }
    state.isPaused = false;
    state.isStopped = false;
    state.audio.playbackRate = Number(state.settings.speed) || 1;
    await state.audio.play();
    setStatus("Playing");
  }

  function togglePause() {
    if (!state.audio) {
      startPlayback();
      return;
    }

    if (state.isPaused) {
      resumePlayback().catch((error) => setStatus(`Error: ${error.message || String(error)}`));
      return;
    }

    state.audio.pause();
    state.isPaused = true;
    state.isPlaying = false;
    setStatus("Paused");
  }

  function stopPlayback(status = "Stopped") {
    state.generationToken += 1;
    state.sessionToken += 1;
    state.isStopped = true;
    state.isPaused = false;
    state.isPlaying = false;
    resetGeneratedAudioCache();
    clearAudio();
    clearHighlight();
    setStatus(status);
    updateMeta();
  }

  function previousChunk() {
    if (!state.chunks.length) {
      prepareChunks();
    }
    state.currentIndex = clamp(state.currentIndex - 1, 0, Math.max(0, state.chunks.length - 1));
    if (!state.isStopped) playCurrentChunk();
    else {
      highlightCurrentChunk();
      updateMeta();
      setStatus("Idle");
    }
  }

  function nextChunk() {
    if (!state.chunks.length) {
      prepareChunks();
    }
    state.currentIndex = clamp(state.currentIndex + 1, 0, Math.max(0, state.chunks.length - 1));
    if (!state.isStopped) playCurrentChunk();
    else {
      highlightCurrentChunk();
      updateMeta();
      setStatus("Idle");
    }
  }

  async function changeSpeed(delta) {
    const nextSpeed = Number(clamp((Number(state.settings.speed) || 1) + delta, 0.5, 2.5).toFixed(1));
    state.settings.speed = nextSpeed;
    if (state.audio) state.audio.playbackRate = nextSpeed;
    state.sessionToken += 1;
    resetGeneratedAudioCache();
    updateMeta();
    if (!state.isStopped) prefetchNextChunk(state.sessionToken);
    try {
      await chrome.storage.sync.set({ speed: nextSpeed });
    } catch (error) {
      setStatus(`Error: Could not save speed (${error.message || String(error)})`);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === "Y_TTS_SHOW_PLAYER") {
      ensurePlayer();
      loadSettings()
        .then(() => {
          setStatus("Idle");
          sendResponse({ ok: true });
        })
        .catch((error) => {
          setStatus(`Error: ${error.message || String(error)}`);
          sendResponse({ ok: false, error: error.message || String(error) });
        });
      return true;
    }

    if (message.type === "Y_TTS_PLAY") {
      ensurePlayer();
      startPlayback()
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
      return true;
    }

    if (message.type === "Y_TTS_PLAY_TEXT") {
      ensurePlayer();
      startPlaybackFromText(message.text || "")
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
      return true;
    }

    return false;
  });
})();
