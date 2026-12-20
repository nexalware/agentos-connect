"use strict";

const VOICE = {
  rate: 16000,
  before: 2,
  pause: 0.9,
  shortest: 0.15,
  interrupts: 0.5,
  quieter: 0.25,
  ahead: 2,
  pauseOnce: 2.5,
  longest: 60,
  early: 1.2,
  part: 190,
};

const NOISE = /^(you|thank you|thanks|thanks for watching|thank you for watching|bye|okay|so|hmm|uh|um)$/;

const LANGUAGE_KEY = "connect-language";
const LANGUAGES = {
  en: "English", yo: "Yoruba", ha: "Hausa", ar: "Arabic", zh: "Chinese", nl: "Dutch", fr: "French", de: "German",
  hi: "Hindi", it: "Italian", ja: "Japanese", ko: "Korean", pt: "Portuguese", ru: "Russian", es: "Spanish",
  sw: "Swahili", tr: "Turkish",
};

const live = {
  on: false,
  once: false,
  speech: null,
  earlyBusy: false,
  earlyAfter: 0,
  id: "",
  language: "",
  context: null,
  speaker: null,
  volume: null,
  stream: null,
  node: null,
  finder: null,
  hearing: false,
  doubt: false,
  heardSaying: "",
  sendAfter: false,
  understanding: 0,
  said: "",
  turn: 0,
  parts: [],
  part: null,
  playing: null,
  muted: false,
  talking: false,
  question: null,
};

/**
 * Turn the agent's Markdown into words to say.
 * @param {string} text The agent's words.
 * @returns {string} The same without marks, code and web addresses.
 */
function spokenWords(text) {
  return text
    .replace(/^:{3,}\s*writing\b[\s\S]*?(^:{3,}\s*$|(?![\s\S]))/gim, " The text is in the chat, ready to copy. ")
    .replace(/```[\s\S]*?(```|$)/g, " The code is in the chat. ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "the link in the chat")
    .replace(/^\s*(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, " ")
    .replace(/\|/g, ", ")
    .replace(/[*_`~]/g, "")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{20E3}\u{200D}]/gu, "")
    .replace(/([^\s.!?…:;,])[ \t]*\n+/g, "$1.\n")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Split words into parts short enough for every voice, at the ends of sentences where possible.
 * @param {string} text The words to say.
 * @returns {string[]} The parts, in order.
 */
function spokenParts(text) {
  const parts = [];
  let current = "";
  for (let sentence of text.split(/(?<=[.!?…])\s+/)) {
    while (sentence.length > VOICE.part) {
      const space = sentence.lastIndexOf(" ", VOICE.part);
      const cut = space > 0 ? space : VOICE.part;
      if (current) parts.push(current);
      current = "";
      parts.push(sentence.slice(0, cut));
      sentence = sentence.slice(cut).trim();
    }
    if (current && current.length + sentence.length + 1 > VOICE.part) {
      parts.push(current);
      current = "";
    }
    current = `${current} ${sentence}`.trim();
  }
  if (current) parts.push(current);
  return parts.filter((p) => /[\p{L}\p{N}]/u.test(p));
}

/**
 * Take the finished sentences from words that are still arriving.
 * @param {string} text The words so far that were not said yet.
 * @returns {[string, string]} What can be said now, and the rest.
 */
function finishedSentences(text) {
  if ((text.match(/```/g) || []).length % 2 || (text.match(/^:{3,}/gm) || []).length % 2) return ["", text];
  let end = 0;
  for (const match of text.matchAll(/[.!?…:][)"'*_]*\s+|\n+/g)) {
    const next = match.index + match[0].length;
    if (!/(^|\s)\d+\.\s+$/.test(text.slice(0, next))) end = next;
  }
  return [text.slice(0, end), text.slice(end)];
}

/**
 * Make a WAV file from recorded pieces, louder when the person was quiet.
 * @param {Float32Array[]} pieces The sound, at 16 kHz.
 * @returns {ArrayBuffer} The file.
 */
function wavFile(pieces) {
  const count = pieces.reduce((n, p) => n + p.length, 0);
  let highest = 0.01;
  for (const piece of pieces) for (const sample of piece) highest = Math.max(highest, Math.abs(sample));
  const louder = Math.min(8, 0.9 / highest);
  const file = new DataView(new ArrayBuffer(44 + count * 2));
  const word = (offset, text) => [...text].forEach((c, i) => file.setUint8(offset + i, c.charCodeAt(0)));
  word(0, "RIFF");
  file.setUint32(4, 36 + count * 2, true);
  word(8, "WAVEfmt ");
  file.setUint32(16, 16, true);
  file.setUint16(20, 1, true);
  file.setUint16(22, 1, true);
  file.setUint32(24, VOICE.rate, true);
  file.setUint32(28, VOICE.rate * 2, true);
  file.setUint16(32, 2, true);
  file.setUint16(34, 16, true);
  word(36, "data");
  file.setUint32(40, count * 2, true);
  let at = 44;
  for (const piece of pieces) {
    for (const sample of piece) {
      file.setInt16(at, Math.max(-1, Math.min(1, sample * louder)) * 32767, true);
      at += 2;
    }
  }
  return file.buffer;
}

/** Show what the voice is doing now. */
function showVoice() {
  if (!live.on) return;
  let words = "Listening. Just talk.";
  let mood = "listening";
  if (live.hearing) [words, mood] = ["I hear you…", "hearing"];
  else if (live.understanding) [words, mood] = [live.once ? "Writing it down…" : "Got it…", "working"];
  else if (live.once) words = "Listening. Say your message.";
  else if (live.talking) [words, mood] = ["Speaking. Talk to interrupt.", "speaking"];
  else if (live.question) [words, mood] = ["Waiting for your answer on the card above.", "working"];
  else if (state.runId) [words, mood] = ["Working on it. You can still talk.", "working"];
  $("voice-end").textContent = live.once ? (live.hearing ? "Done" : "Cancel") : "End";
  $("voice-state").textContent = words;
  $("voice-bar").dataset.mood = mood;
}

/**
 * Say why voice cannot go on, in the chat.
 * @param {string} text What happened and what to do.
 */
function voiceAlert(text) {
  $("column").append(el("div", "alert", text));
  scrollDown();
}

/**
 * Say something about the conversation itself, in the chat and aloud.
 * @param {string} text The words.
 */
function tell(text) {
  const block = agentBlock();
  block.body.append(el("p", "", text));
  $("column").append(block.root);
  scrollDown();
  say(text);
}

/**
 * Ask for the microphone and listen.
 * @param {boolean} once Only for one message, which becomes text in the box; else a conversation.
 */
async function startVoice(once) {
  if (live.on) return;
  $("mic").disabled = true;
  try {
    const can = await api("/api/voice");
    if (!can.listen) {
      voiceAlert("This app has no voice service yet. Its owner can add a Groq or OpenAI key to turn voice on.");
      return;
    }
    const numbers = await fetch("/static/speech-model.bin");
    if (!numbers.ok) throw new Error("a part of the page is missing. Reload it and try again.");
    live.finder = new TurnFinder(new SpeechDetector(await numbers.arrayBuffer()));
    live.context = new AudioContext();
    live.context.resume();
    live.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
    });
    await live.context.audioWorklet.addModule("/static/voice-worklet.js");
    live.node = new AudioWorkletNode(live.context, "microphone", { numberOfOutputs: 0 });
    live.node.port.onmessage = (event) => hear(event.data);
    live.context.createMediaStreamSource(live.stream).connect(live.node);
    live.speaker = new AudioContext({ latencyHint: "playback" });
    live.speaker.resume();
    live.volume = live.speaker.createGain();
    live.volume.connect(live.speaker.destination);
    live.stream.getAudioTracks()[0].onended = () => {
      stopVoice();
      voiceAlert("The microphone was disconnected, so I stopped listening.");
    };
    Object.assign(live, {
      on: true, id: crypto.randomUUID(), language: "", hearing: false, doubt: false, heardSaying: "", sendAfter: false, understanding: 0, said: "", parts: [], part: null, talking: false, muted: false, silent: once || !can.speak, once, speech: null,
    });
    $("voice-bar").hidden = false;
    $("mic").classList.add("on");
    $("mic").setAttribute("aria-label", once ? "Done talking" : "End voice conversation");
    $("mic").title = once ? "Done talking" : "End voice conversation";
    showVoice();
  } catch (error) {
    releaseMicrophone();
    const reasons = {
      NotAllowedError: "I can't hear you because the microphone is blocked. Allow it for this page in your browser's address bar, then press the mic again.",
      NotFoundError: "I can't find a microphone. Connect one, then press the mic again.",
      NotReadableError: "Another app is using your microphone. Close it, then press the mic again.",
    };
    voiceAlert(reasons[error.name] || (navigator.mediaDevices ? `Voice could not start: ${error.message}` : "Voice needs a secure (https) page."));
  } finally {
    $("mic").disabled = false;
  }
}

/** Let go of the microphone and the speakers. */
function releaseMicrophone() {
  if (live.node) live.node.port.onmessage = null;
  live.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  live.context?.close().catch(() => {});
  live.speaker?.close().catch(() => {});
  Object.assign(live, { context: null, speaker: null, volume: null, stream: null, node: null });
}

/** End the live conversation; a task already running goes on. */
function stopVoice() {
  if (!live.on) return;
  live.on = false;
  endSpeech();
  hush();
  releaseMicrophone();
  $("voice-bar").hidden = true;
  $("mic").classList.remove("on");
  $("mic").setAttribute("aria-label", "Talk");
  $("mic").title = "Talk";
}

/** Finish speaking once: use what was said so far, or cancel when nothing was. */
function doneSpeaking() {
  if (live.hearing) finishClip();
  else if (!live.understanding) stopVoice();
}

/**
 * Begin something the person says: their words appear while they talk.
 * @returns {{ended: boolean, next: number, bubble: HTMLElement|null, before: string}} What is known of it.
 */
function beginSpeech() {
  const typed = $("message").value.trim();
  return { ended: false, next: VOICE.before + VOICE.early, bubble: null, before: live.once && typed ? `${typed} ` : "" };
}

/** Take away words that were shown early and turned out to be nothing. */
function endSpeech() {
  if (!live.speech) return;
  live.speech.ended = true;
  live.speech.bubble?.remove();
  live.speech = null;
}

/**
 * Show what the person said so far: in the message box when speaking once, else as their message.
 * @param {object} speech From beginSpeech.
 * @param {string} text The words.
 */
function showHeard(speech, text) {
  if (live.once) {
    $("message").value = (speech.before + text).slice(0, $("message").maxLength);
    resizeBox();
    return;
  }
  if (!speech.bubble) {
    speech.bubble = el("div", "msg-user hearing");
    $("column").querySelector(".welcome")?.remove();
    $("column").append(speech.bubble);
  }
  speech.bubble.textContent = text.replace(/[.!?…]+$/, "");
  scrollDown();
}

/**
 * Turn what was said so far into text while the person still talks. It is only shown, never acted on.
 * @param {object} speech From beginSpeech.
 */
async function hearEarly(speech) {
  if (live.earlyBusy || Date.now() < live.earlyAfter) return;
  live.earlyBusy = true;
  try {
    const response = await listenTo(wavFile(live.finder.said()), true);
    if (response.status === 429) live.earlyAfter = Date.now() + 20000;
    const { text = "" } = response.ok ? await response.json() : {};
    if (live.on && !speech.ended && /[\p{L}\p{N}]/u.test(text) && !NOISE.test(plainWords(text))) showHeard(speech, text);
  } catch {
    live.earlyAfter = Date.now() + 5000;
  } finally {
    live.earlyBusy = false;
  }
}

/**
 * Send a recording to be turned into text.
 * @param {ArrayBuffer} recording A WAV file.
 * @param {boolean} early Whether the person is still talking.
 * @returns {Promise<Response>} The app's answer.
 */
function listenTo(recording, early) {
  return fetch(`/api/voice/listen?early=${early}&language=${$("voice-language").value}`, {
    method: "POST", headers: { "Content-Type": "audio/wav", "X-Connect": "1" }, body: recording, credentials: "same-origin",
  });
}

/**
 * Listen to one piece of sound.
 * @param {Float32Array} piece The sound.
 */
function hear(piece) {
  if (!live.on || (live.once && live.understanding)) return;
  const loud = Math.sqrt(piece.reduce((sum, x) => sum + x * x, 0) / piece.length);
  $("voice-level").style.setProperty("--level", Math.min(1, loud * 12).toFixed(2));
  const change = live.finder.hear(piece, live.talking, live.once ? VOICE.pauseOnce : VOICE.pause);
  const length = live.finder.length;
  if (change === "started") {
    live.hearing = true;
    live.speech = beginSpeech();
    live.doubt = live.talking;
    if (live.doubt) loudness(VOICE.quieter);
    else hold();
    showVoice();
  } else if (live.doubt && live.finder.voiced >= VOICE.interrupts && live.talking) {
    live.doubt = false;
    hold();
    showVoice();
  } else if (live.hearing && (change === "ended" || length >= VOICE.longest)) {
    finishClip();
  } else if (live.hearing && !live.doubt && length >= live.speech.next) {
    live.speech.next = length + (length < 10 ? 2 : 4);
    hearEarly(live.speech);
  }
}

/** The person stopped talking: act on what they said, or go on when it was only a noise. */
function finishClip() {
  const { speech, finder, doubt } = live;
  const { voiced } = finder;
  const said = finder.said();
  finder.restart();
  live.hearing = false;
  live.doubt = false;
  if (voiced >= VOICE.shortest) {
    if (live.once) releaseMicrophone();
    understand(wavFile(said), voiced < 0.6, speech, doubt);
    return;
  }
  endSpeech();
  loudness(1);
  goOn();
}

/**
 * Send pressed while speaking once: turn the microphone off at once, and send when the last words are in.
 * @returns {boolean} Whether the message is sent later, by itself.
 */
function sendWhenWritten() {
  if (!live.on || !live.once) return false;
  if (live.hearing) finishClip();
  if (!live.understanding) {
    stopVoice();
    return false;
  }
  live.sendAfter = true;
  return true;
}

/**
 * Turn a recording into text and act on it.
 * @param {ArrayBuffer} recording A WAV file.
 * @param {boolean} short Whether it is so short that it may be a cough, which comes back as a made-up word.
 * @param {object} speech From beginSpeech.
 * @param {boolean} doubt Whether the app went on speaking, because it may be only a noise or its own voice.
 */
async function understand(recording, short, speech, doubt) {
  live.understanding++;
  showVoice();
  let used = false;
  try {
    const response = await listenTo(recording, false);
    const heard = await response.json().catch(() => ({}));
    if (!live.on) return;
    speech.ended = true;
    if (!response.ok) {
      if (!doubt) tell(response.status === 429 ? "One moment, I'm a bit busy. Please say that again in a few seconds." : "Sorry, I couldn't hear that. Please try again.");
      return;
    }
    if (!/[\p{L}\p{N}]/u.test(heard.text || "")) return;
    if (short && NOISE.test(plainWords(heard.text))) return;
    if (/^(thanks|thank you)( so much)? for watching$/.test(plainWords(heard.text))) return;
    if (ownWords(heard.text)) return;
    used = true;
    if (live.once) {
      showHeard(speech, heard.text);
      return;
    }
    hush();
    live.language = heard.language || "";
    await told(heard.text, speech.bubble || el("div", "msg-user"));
  } catch (error) {
    if (live.on) voiceAlert(error.message);
  } finally {
    live.understanding--;
    speech.ended = true;
    if (!live.hearing) loudness(1);
    if (!used) speech.bubble?.remove();
    if (live.speech === speech) live.speech = null;
    if (live.on && live.once) {
      const { sendAfter } = live;
      stopVoice();
      $("message").focus();
      if (sendAfter) $("composer").requestSubmit();
    } else if (live.on) goOn();
  }
}

/**
 * Make words easy to compare.
 * @param {string} text What the person said.
 * @returns {string} The same in small letters, without punctuation.
 */
function plainWords(text) {
  return text.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}' ]/gu, "").trim();
}

/**
 * Whether the microphone only caught what the app itself was saying.
 * @param {string} text What was heard.
 * @returns {boolean} True when it is three or more words in a row that the app just said.
 */
function ownWords(text) {
  const plain = plainWords(text).replace(/\s+/g, " ");
  return plain.split(" ").length >= 3 && ` ${live.heardSaying} `.includes(` ${plain} `);
}

/**
 * Act on what the person said: answer a question card, add to the work going on, or start a new task.
 * A yes is never taken by voice, since a microphone can pick up someone else's.
 * @param {string} text Their words.
 * @param {HTMLElement} bubble Their message on the page.
 */
async function told(text, bubble) {
  const plain = plainWords(text);
  $("column").querySelector(".welcome")?.remove();
  showSaid(bubble, text);
  if (/^(stop|stop it|cancel|cancel that|never mind|stop working)$/.test(plain)) {
    if (state.runId) {
      await stopRun();
      tell("Okay, I stopped.");
    }
    return;
  }
  if (/^(goodbye|bye bye|end the conversation)$/.test(plain)) {
    stopVoice();
    return;
  }
  if (live.question) {
    if (/^(no|nope|no thanks|don't|don't allow|don't do it|do not)\b/.test(plain)) {
      live.question.refuse();
      if (plain.split(" ").length < 5) return;
    }
    if (/^(yes|yeah|yep|ok|okay|sure|allow|go ahead|do it|please do)\b/.test(plain)) {
      tell("To keep you safe, I need you to press Allow on the screen.");
      return;
    }
  }
  if (state.runId) {
    const { added, problem } = await api(`/api/runs/${state.runId}/messages`, { method: "POST", body: { message: text, spoken: true } }).catch((error) => ({ problem: error.message }));
    if (problem) {
      bubble.remove();
      tell(problem);
      return;
    }
    if (added) {
      state.interject?.(text, bubble);
      live.muted = true;
      if (live.question) tell("I'll look at that once you answer the question on the screen.");
      return;
    }
    await new Promise((done) => { live.afterRun = done; if (!state.runId) done(); });
  }
  await ask(text, true, bubble, [], takeQuote());
}

/**
 * Say the agent's words as they arrive, one finished sentence at a time.
 * @param {string} text The new words.
 */
function sayArriving(text) {
  if (!live.on || live.muted) return;
  const [ready, rest] = finishedSentences(live.said + text);
  live.said = rest;
  if (ready) say(ready);
}

/** Say what is left once the agent finished writing. */
function sayRest() {
  const rest = live.said;
  live.said = "";
  if (live.on && rest) say(rest);
}

/**
 * Say something after what is already being said.
 * @param {string} text The words, with or without Markdown.
 */
function say(text) {
  if (!live.on || live.silent) return;
  for (const words of spokenParts(spokenWords(text))) {
    const last = live.parts.at(-1);
    if (last && !last.sound && last.words.length + words.length < VOICE.part) last.words += ` ${words}`;
    else live.parts.push({ words, dropped: false, sound: null, from: 0 });
  }
  goOn();
}

/** Say what is waiting, unless the person is talking. */
function goOn() {
  if (live.on && live.talking) makeNext();
  if (live.on && !live.talking && !live.hearing && !live.understanding && live.parts.length) talk(live.turn);
  showVoice();
}

/** Make the next parts' speech early, so there is no gap between sentences. */
function makeNext() {
  for (const part of live.parts.slice(0, VOICE.ahead)) part.sound ||= makeSound(part);
}

/**
 * Play the waiting parts in order, making the next ones while the current one plays.
 * @param {number} turn Stops when the person talks.
 */
async function talk(turn) {
  live.talking = true;
  while (live.parts.length) {
    const part = live.parts.shift();
    live.part = part;
    part.sound ||= makeSound(part);
    makeNext();
    const sound = await part.sound;
    if (!live.on || turn !== live.turn) return;
    live.heardSaying = plainWords(`${live.heardSaying} ${part.words}`).replace(/\s+/g, " ").slice(-600);
    if (sound) await play(sound, part.from);
    if (!live.on || turn !== live.turn) return;
    live.playing = null;
  }
  live.part = null;
  live.talking = false;
  showVoice();
}

/**
 * Get one part's speech, waiting when every voice is busy.
 * @param {{words: string, dropped: boolean}} part The words.
 * @returns {Promise<AudioBuffer|null>} The sound; null when it cannot be made.
 */
async function makeSound(part) {
  for (let tries = 0; tries < 4; tries++) {
    if (!live.on || part.dropped) return null;
    try {
      const response = await fetch("/api/voice/speak", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Connect": "1" }, credentials: "same-origin",
        body: JSON.stringify({ text: part.words, language: live.language, conversation: live.id }),
      });
      if (response.ok) return await live.speaker.decodeAudioData(await response.arrayBuffer());
      if (response.status !== 429) break;
      await new Promise((done) => { setTimeout(done, 1000 * Math.min(20, Number(response.headers.get("retry-after")) || 5)); });
    } catch {
      break;
    }
  }
  if (live.on && !part.dropped && !live.warned) {
    live.warned = true;
    voiceAlert("I can't speak right now, so please read my answers here. I can still hear you.");
  }
  return null;
}

/**
 * Change how loud the app speaks, smoothly.
 * @param {number} level From 0 to 1.
 */
function loudness(level) {
  live.volume?.gain.setTargetAtTime(level, live.speaker.currentTime, 0.04);
}

/**
 * Play one sound and wait until it ends or is interrupted.
 * @param {AudioBuffer} sound The sound.
 * @param {number} from Where to begin, in seconds; more than 0 after an interruption that was nothing.
 * @returns {Promise<void>} Done when it is over.
 */
function play(sound, from) {
  return new Promise((done) => {
    const { speaker } = live;
    const source = speaker.createBufferSource();
    const edge = speaker.createGain();
    const now = speaker.currentTime;
    edge.gain.setValueAtTime(0, now);
    edge.gain.linearRampToValueAtTime(1, now + 0.01);
    source.buffer = sound;
    source.connect(edge).connect(live.volume);
    source.onended = done;
    live.playing = { source, edge, began: now - from };
    if (!live.doubt) loudness(1);
    source.start(now, from);
  });
}

/** Stop speaking at once, but keep the words and the place, in case it was only a cough or a door. */
function hold() {
  live.turn++;
  const { part, playing, speaker } = live;
  if (playing && speaker) {
    const now = speaker.currentTime;
    if (part) part.from = Math.max(0, now - playing.began - 0.3);
    playing.edge.gain.setTargetAtTime(0, now, 0.01);
    playing.source.stop(now + 0.06);
  }
  if (part) live.parts.unshift(part);
  live.part = null;
  live.talking = false;
  live.playing = null;
}

/** Stop speaking at once and forget what was still to be said. */
function hush() {
  hold();
  for (const part of live.parts) part.dropped = true;
  live.parts = [];
  live.said = "";
}

/**
 * Open or close the choice between talking live and speaking once.
 * @param {boolean} open Whether to open it.
 */
function showMicMenu(open) {
  $("mic-menu").hidden = !open;
  $("mic").setAttribute("aria-expanded", String(open));
  $("mic-once").disabled = Boolean(state.runId);
  if (open) $("mic-talk").focus();
}

document.addEventListener("DOMContentLoaded", () => {
  const own = localStorage.getItem(LANGUAGE_KEY) ?? navigator.language.slice(0, 2);
  for (const [code, name] of Object.entries(LANGUAGES)) $("voice-language").append(new Option(name, code));
  $("voice-language").value = own in LANGUAGES ? own : "";
  $("voice-language").addEventListener("change", () => localStorage.setItem(LANGUAGE_KEY, $("voice-language").value));
  $("message").addEventListener("input", () => { if (live.on && live.once) stopVoice(); });
  for (const id of ["new-chat", "nav-connections", "nav-history"]) {
    $(id).addEventListener("click", () => { if (live.on && live.once) stopVoice(); });
  }
  $("mic").addEventListener("click", () => {
    if (!live.on) showMicMenu($("mic-menu").hidden);
    else if (live.once) doneSpeaking();
    else stopVoice();
  });
  for (const [id, once] of [["mic-talk", false], ["mic-once", true]]) {
    $(id).addEventListener("click", () => {
      showMicMenu(false);
      startVoice(once);
    });
  }
  document.addEventListener("click", (event) => { if (!event.target.closest(".mic-box")) showMicMenu(false); });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || $("mic-menu").hidden) return;
    showMicMenu(false);
    $("mic").focus();
  });
  $("voice-end").addEventListener("click", () => (live.once ? doneSpeaking() : stopVoice()));
});
