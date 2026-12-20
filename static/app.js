"use strict";

const state = {
  mode: "login",
  chatId: null,
  runId: null,
  services: [],
  filter: "All",
  polling: null,
};

const $ = (id) => document.getElementById(id);

const IDEAS = {
  notion: "Find my pages about the launch and summarise what is still open",
  linear: "Create an issue: the login button does not work on mobile",
  atlassian: "Show my open Jira issues, newest first",
  sentry: "List the newest unresolved errors and what causes them",
  vercel: "Did my latest deployment succeed? Show any build errors",
  github: "Summarise the open pull requests in my main repository",
  supabase: "List my projects and the tables in the main database",
  canva: "Find my most recent designs",
  deepwiki: "Using DeepWiki, explain how the vercel/next.js router is organised",
  context7: "Show the current docs for FastAPI background tasks",
  exa: "Search the web for this week's news about MCP",
  huggingface: "Find the most downloaded small speech-to-text models",
};

/**
 * Call the app's API as the logged-in person.
 * @param {string} path The API path.
 * @param {{method?: string, body?: object}} [options] The method and JSON body.
 * @returns {Promise<any>} The JSON answer.
 */
async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || "GET",
    headers: { "Content-Type": "application/json", "X-Connect": "1" },
    body: options.body ? JSON.stringify(options.body) : undefined,
    credentials: "same-origin",
  });
  if (response.status === 401 && path !== "/api/login") {
    showAuth();
    throw new Error("Please log in");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = Array.isArray(data.detail) ? data.detail.map((d) => d.msg).join(", ") : data.detail;
    throw Object.assign(new Error(detail || `Something went wrong (${response.status})`), { status: response.status });
  }
  return data;
}

/**
 * Make an element with classes and text.
 * @param {string} tag The tag name.
 * @param {string} [className] Its classes.
 * @param {string} [text] Its text, never read as HTML.
 * @returns {HTMLElement} The element.
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Make a button.
 * @param {string} className Its classes.
 * @param {string} text Its label.
 * @param {() => void} onClick What it does.
 * @returns {HTMLButtonElement} The button.
 */
function button(className, text, onClick) {
  const b = el("button", className, text);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/**
 * Make a link that opens in a new tab, only for https addresses.
 * @param {string} className Its classes.
 * @param {string} text Its label.
 * @param {string} href The https address.
 * @returns {HTMLAnchorElement|null} The link, or null for any other address.
 */
function outLink(className, text, href) {
  if (!/^https:\/\//.test(href || "")) return null;
  const a = el("a", className, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

/**
 * Escape text for HTML.
 * @param {string} text Any text.
 * @returns {string} Safe HTML.
 */
function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/**
 * A small square with a service's first letter.
 * @param {string} name The service's name.
 * @returns {HTMLElement} The mark.
 */
function monogram(name) {
  const mark = el("span", "mono", name.replace(/[^A-Za-z0-9]/g, "").slice(0, 1).toUpperCase());
  mark.title = name;
  return mark;
}

/** Show the log-in page. */
function showAuth() {
  $("app").hidden = true;
  $("auth").hidden = false;
  showCodeStep(false);
}

/**
 * Switch between choosing how to sign in and typing the code.
 * @param {boolean} open Whether the code step shows.
 */
function showCodeStep(open) {
  $("auth-start").hidden = open;
  $("code-form").hidden = !open;
  $("auth-error").hidden = true;
  $("auth-code").value = "";
  if (open) $("auth-code").focus();
}

/**
 * Do one step of signing in, and say what went wrong.
 * @param {HTMLButtonElement} pressed The button, turning while it works.
 * @param {string} doing What the button says meanwhile.
 * @param {() => Promise<void>} work The step.
 */
async function signInStep(pressed, doing, work) {
  if (pressed.disabled) return;
  const label = pressed.textContent;
  const boxes = [$("auth-email"), $("auth-code")];
  pressed.disabled = true;
  pressed.textContent = doing;
  pressed.classList.add("loading");
  for (const box of boxes) box.readOnly = true;
  $("auth-error").hidden = true;
  try {
    await work();
  } catch (error) {
    $("auth-error").textContent = error.message;
    $("auth-error").hidden = false;
    if (!$("code-form").hidden) $("auth-code").select();
  } finally {
    pressed.disabled = false;
    pressed.textContent = label;
    pressed.classList.remove("loading");
    for (const box of boxes) box.readOnly = false;
  }
}

/** Send a code to the address in the box and ask for it. */
async function sendCode() {
  const email = $("auth-email").value.trim();
  const { in_terminal: inTerminal } = await api("/api/sign-in/email", { method: "POST", body: { email } });
  showCodeStep(true);
  $("code-sent").textContent = inTerminal
    ? "No email service is set up yet, so your code is in the terminal where the app runs."
    : `We sent it to ${email}. It works for 10 minutes. Check your spam folder if you can't find it.`;
}

/** Say why Google or GitHub sign-in did not work, when the person was just sent back from there. */
function showSignInProblem() {
  const reason = new URLSearchParams(location.search).get("sign_in");
  if (!reason) return;
  history.replaceState(null, "", "/");
  $("auth-error").textContent = reason.slice(0, 200);
  $("auth-error").hidden = false;
}

/** Ask the person if they really want to log out. */
function askToLogOut() {
  showMeMenu(false);
  $("log-out-problem").hidden = true;
  $("log-out").showModal();
  $("log-out-yes").focus();
}

/** Log out, and stay logged in with a message when the server could not do it. */
async function logOut() {
  const pressed = $("log-out-yes");
  pressed.disabled = true;
  pressed.classList.add("loading");
  try {
    await api("/api/logout", { method: "POST" });
    stopVoice();
    forgetOpenChat();
    showAuth();
    $("log-out").close();
  } catch {
    if ($("app").hidden) $("log-out").close();
    $("log-out-problem").hidden = false;
  } finally {
    pressed.disabled = false;
    pressed.classList.remove("loading");
  }
}

/** Open the app for the logged-in person, or the log-in page. */
async function start() {
  let me;
  try {
    me = await api("/api/me");
  } catch {
    return;
  }
  $("auth").hidden = true;
  $("app").hidden = false;
  showPerson(me);
  await Promise.all([loadServices(), loadChats(), loadModels()]);
  showView("chat");
  if (!await returnToChat() && !state.chatId) renderWelcome();
}

/**
 * Keep the open chat in mind, so a refreshed page opens it again.
 * @param {string|null} id The chat; null for none.
 */
function keepChat(id) {
  state.chatId = id;
  if (id) sessionStorage.setItem("chat", id);
  else sessionStorage.removeItem("chat");
}

/**
 * Open the chat the agent is working in, or the one this tab had open before it was refreshed.
 * @returns {Promise<boolean>} Whether a chat was opened.
 */
async function returnToChat() {
  try {
    const now = await api("/api/runs/working");
    const last = sessionStorage.getItem("chat");
    const chat = now.run_id ? { id: now.chat_id, title: now.title } : (await api("/api/chats")).find((c) => c.id === last);
    if (chat) await openChat(chat.id, chat.title);
    return Boolean(chat);
  } catch {
    keepChat(null);
    return false;
  }
}

/**
 * Show the assistant or the Connections page.
 * @param {"chat"|"connections"|"history"|"settings"} name Which one.
 * @returns {Promise<void>} Done once the page is up to date.
 */
async function showView(name) {
  for (const view of ["chat", "connections", "history", "settings"]) {
    $(`view-${view}`).hidden = name !== view;
    $(`nav-${view}`)?.classList.toggle("active", name === view);
  }
  if (name === "settings") await loadSettings();
  if (name === "history") await loadHistory();
  if (name === "connections") await loadServices();
  if (name === "chat") $("message").focus();
}

/** Load the person's chats into the sidebar. */
async function loadChats() {
  const chats = await api("/api/chats");
  const list = $("chat-list");
  list.replaceChildren();
  if (!chats.length) list.append(el("li", "empty-list", "No chats yet"));
  for (const chat of chats) {
    const item = el("li", chat.id === state.chatId ? "active" : "");
    const open = button("open", chat.title, () => openChat(chat.id, chat.title));
    open.title = chat.title;
    const more = button("more", "⋯", () => showChatMenu(chat, item, more));
    more.setAttribute("aria-label", `Options for ${chat.title}`);
    more.setAttribute("aria-haspopup", "menu");
    item.append(open, more);
    list.append(item);
  }
}

/**
 * The agent's part of the conversation.
 * @returns {{root: HTMLElement, trail: HTMLElement, body: HTMLElement, words: string, waiting: boolean}} The block, its parts and the words in it.
 */
function agentBlock() {
  const root = el("div", "msg-agent");
  const trail = el("div", "trail");
  const body = el("div", "body");
  root.append(el("div", "who", "Assistant"), trail, body);
  return { root, trail, body, words: "", shown: 0, waiting: false, after: [] };
}

/**
 * Open a chat and show its messages, and go on following the agent when it is working in it.
 * @param {string} id The chat.
 * @param {string} title Its title.
 */
async function openChat(id, title) {
  if (state.runId) return;
  keepChat(id);
  replyTo("");
  $("chat-title").textContent = title;
  showView("chat");
  const now = await api("/api/runs/working");
  const working = now.chat_id === id;
  const messages = (await api(`/api/chats/${id}`)).filter((m) => !working || m.id <= now.message_id);
  if (state.chatId !== id || state.runId) return;
  const column = $("column");
  column.replaceChildren();
  if (!messages.length) renderWelcome();
  for (const m of messages) {
    if (m.role === "user") column.append(pictureRow(m.pictures), uploadRow(m.uploads), quoteRow(m.quote), el("div", "msg-user", m.text));
    else if (m.role === "limit") column.append(limitNotice(m.text, m === messages.at(-1)));
    else if (m.role === "stopped") column.append(el("div", "meta", m.text));
    else if (m.role === "error") column.append(el("div", "alert", m.text));
    else {
      const block = agentBlock();
      block.body.innerHTML = markdown(m.text);
      column.append(block.root);
    }
  }
  if (working) follow(now.run_id, now.waiting);
  else if (messages.at(-1)?.role === "user") {
    column.append(el("div", "alert", "The app stopped before this was finished. Check what is already done, then ask me to continue."));
  }
  scrollDown();
  await loadChats();
}

/** Empty the chat page, for a new chat or someone else. */
function forgetOpenChat() {
  keepChat(null);
  replyTo("");
  $("chat-title").textContent = "New chat";
  renderWelcome();
}

/** Start a fresh chat. */
function newChat() {
  if (state.runId) return;
  forgetOpenChat();
  showView("chat");
  loadChats();
}

/** Show the start of a chat, with ideas or a nudge to connect something. */
function renderWelcome() {
  const column = $("column");
  column.replaceChildren();
  const welcome = el("div", "welcome");
  const connected = state.services.filter((s) => s.status === "connected");
  const names = connected.map((s) => s.name);
  const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(" and ");
  welcome.append(
    el("h2", "", "What should we get done?"),
    el("p", "muted", connected.length
      ? `You are connected to ${list}. I can also read websites, pictures and the files you add. Every change waits for your yes.`
      : "I can read websites, search for things, and look at pictures and files you add. Connect your tools, such as Notion or GitHub, and I can work in them too."),
  );
  if (!connected.length) welcome.append(button("btn btn-accent", "Connect a tool", () => showView("connections")));
  const ideas = el("div", "ideas");
  const picks = [
    ...connected.map((s) => ({ service: s.name, text: IDEAS[s.key] || `Using ${s.name}, show me what you can do` })).slice(0, 3),
    { service: "Websites", text: "Open nexalware.com and tell me in three sentences what it offers" },
    { service: "Writing", text: "Write a short, friendly email that asks a client for their feedback" },
  ].slice(0, 4);
  for (const idea of picks) {
    const card = button("idea", "", () => {
      $("message").value = idea.text;
      resizeBox();
      $("message").focus();
    });
    card.append(el("small", "", idea.service), document.createTextNode(idea.text));
    ideas.append(card);
  }
  welcome.append(ideas);
  column.append(welcome);
}

/** Keep the newest message in view. */
function scrollDown() {
  const box = $("messages");
  box.scrollTop = box.scrollHeight;
}

/**
 * Send the message in the box to the agent and follow its work.
 * @param {SubmitEvent} event The form's submit.
 */
async function send(event) {
  event.preventDefault();
  if (sendWhenWritten()) return;
  if (state.runId) {
    await addToTask();
    return;
  }
  if (uploads.waiting.some((u) => !u.ready)) return;
  const pictures = takePictures();
  if (pictures === null) return;
  const files = takeUploads();
  const text = $("message").value.trim() || (pictures.length || files.ids.length ? "Please look at this." : "");
  if (!text || state.runId) return;
  $("message").value = "";
  resizeBox();
  await ask(text, live.on && !live.once, undefined, pictures, takeQuote(), files);
}

/** Give the agent the message in the box while it works; it reads it before its next step. */
async function addToTask() {
  const text = $("message").value.trim();
  if (!text) return;
  if (adding.pictures.length || uploads.waiting.length) {
    $("column").append(el("div", "alert", "Pictures and files can be sent once it has finished. They and your message are still in the box."));
    scrollDown();
    return;
  }
  const quote = takeQuote();
  $("message").value = "";
  resizeBox();
  const waiting = state.interject(text, el("div", "msg-user", text), quote);
  try {
    const { added } = await api(`/api/runs/${state.runId}/messages`, { method: "POST", body: { message: text, quote } });
    if (added) return;
    waiting.remove();
    await new Promise((done) => { live.afterRun = done; if (!state.runId) done(); });
    if (state.runId) {
      $("message").value = text;
      replyTo(quote);
      await addToTask();
      return;
    }
    await ask(text, live.on && !live.once, undefined, [], quote);
  } catch (error) {
    waiting.remove();
    $("message").value = text;
    replyTo(quote);
    resizeBox();
    $("column").append(el("div", "alert", error.message));
    scrollDown();
  }
}

/**
 * Give the agent a message in the open chat, or in a new one.
 * @param {string} text What the person typed or said.
 * @param {boolean} spoken Whether the answer is read aloud.
 * @param {HTMLElement} [bubble] The message already on the page, when it was shown while they spoke.
 * @param {string[]} [pictures] Ids of the pictures that go with it.
 * @param {string} [quote] The part of the chat it replies to.
 * @param {{ids: string[], shown: object[]}} [files] From takeUploads.
 */
async function ask(text, spoken, bubble = el("div", "msg-user"), pictures = [], quote = "", files = { ids: [], shown: [] }) {
  const column = $("column");
  try {
    column.querySelector(".welcome")?.remove();
    column.append(pictureRow(pictures), uploadRow(files.shown), quoteRow(quote));
    showSaid(bubble, text);
    if (!state.chatId) keepChat((await api("/api/chats", { method: "POST" })).id);
    const { run_id: runId } = await api(`/api/chats/${state.chatId}/messages`, { method: "POST", body: { message: text, spoken, pictures, uploads: files.ids, quote, model: $("model").value, time_zone: timeZone() } });
    if ($("chat-title").textContent === "New chat") $("chat-title").textContent = text.slice(0, 60);
    follow(runId);
    loadChats();
  } catch (error) {
    if (error.status === 409 && await returnToChat() && state.runId) {
      $("message").value = text;
      resizeBox();
      return;
    }
    column.append(el("div", "alert", error.message));
  }
}

/**
 * Show the person's finished words at the end of the chat.
 * @param {HTMLElement} bubble The message.
 * @param {string} text Their words.
 */
function showSaid(bubble, text) {
  bubble.textContent = text;
  bubble.classList.remove("hearing");
  $("column").append(bubble);
  scrollDown();
}

/**
 * Write the agent's words on the page at a steady pace. Models send them in lumps, some a whole answer
 * at once; the more is waiting, the faster it goes, so the page is never far behind.
 * @param {{body: HTMLElement, words: string, shown: number, waiting: boolean, after: Function[]}} block The agent's block.
 */
function draw(block) {
  if (block.waiting) return;
  block.waiting = true;
  let last = performance.now();
  let rest = 0;
  const step = (now) => {
    if (now - last < rest) {
      requestAnimationFrame(step);
      return;
    }
    const left = block.words.length - block.shown;
    const wanted = block.shown + Math.ceil((Math.min(100, now - last) / 1000) * Math.max(250, left * 1.2));
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches || now - last > 1000;
    const space = block.words.slice(wanted, wanted + 20).search(/\s/);
    block.shown = still ? block.words.length : Math.min(block.words.length, wanted + Math.max(0, space));
    last = now;
    const box = $("messages");
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const began = performance.now();
    block.body.innerHTML = markdown(block.words.slice(0, block.shown));
    rest = Math.max(30, (performance.now() - began) * 3);
    if (atEnd) scrollDown();
    if (block.shown < block.words.length) {
      requestAnimationFrame(step);
      return;
    }
    block.waiting = false;
    for (const next of block.after.splice(0)) next();
    if (atEnd) scrollDown();
  };
  requestAnimationFrame(step);
}

/**
 * Do something once all the agent's words so far are on the page.
 * @param {{waiting: boolean, after: Function[]}} block The agent's block.
 * @param {Function} next What to do.
 */
function afterWords(block, next) {
  if (block.waiting) block.after.push(next);
  else next();
}

/**
 * Follow a run's events: the agent's words, tools, approvals and sign-ins.
 * @param {string} runId The run.
 * @param {{text: string, quote: string}[]} [waiting] Messages the person sent during it, which the agent has not read yet.
 */
function follow(runId, waiting = []) {
  state.runId = runId;
  setWorking(true);
  let block = agentBlock();
  const working = el("div", "working");
  working.append(el("span", "dot"), document.createTextNode("Working"));
  block.root.append(working);
  $("column").append(block.root);
  scrollDown();
  let plan = null;
  let wrote = false;
  const unread = [];
  const questions = new Map();
  state.interject = (text, bubble, quote = "") => {
    const box = el("div", "waiting");
    const note = el("small", "waiting-note", live.question || block.trail.querySelector(".notice-actions") ? "It will read this after you answer the question above" : "It will read this in a moment");
    box.append(quoteRow(quote), bubble, note);
    bubble.textContent = text;
    bubble.classList.remove("hearing");
    const entry = { text, box, note, remove: () => { if (unread.includes(entry)) unread.splice(unread.indexOf(entry), 1); box.remove(); } };
    unread.push(entry);
    $("column").append(box);
    scrollDown();
    return entry;
  };
  const read = (entry) => {
    unread.splice(unread.indexOf(entry), 1);
    entry.note.remove();
    $("column").append(entry.box);
  };
  const nextBlock = () => {
    block = agentBlock();
    block.root.append(working);
    $("column").append(block.root, ...unread.map((entry) => entry.box));
  };
  for (const { text, quote } of waiting) state.interject(text, el("div", "msg-user"), quote);
  const source = new EventSource(`/api/runs/${runId}/events`);

  source.onmessage = (message) => {
    const event = JSON.parse(message.data);
    const saidSince = block.root !== $("column").lastElementChild && !unread.length && !live.speech?.bubble;
    if (saidSince && !["heard", "answered", "end", "done"].includes(event.kind)) nextBlock();
    if (event.kind === "text") {
      wrote = true;
      block.words += event.text;
      draw(block);
      sayArriving(event.text);
    } else if (event.kind === "tool") {
      block.trail.querySelectorAll(".live").forEach((s) => s.classList.remove("live"));
      const step = el("div", "step live");
      step.append(el("span", "dot"), document.createTextNode("Using "), el("code", "", event.tool));
      block.trail.append(step);
    } else if (event.kind === "approval") {
      sayRest();
      const question = approvalNotice(event);
      questions.set(event.id, question);
      block.trail.append(question.root);
    } else if (event.kind === "answered") {
      questions.get(event.id)?.settle(event);
      for (const entry of unread) entry.note.textContent = "It will read this in a moment";
    } else if (event.kind === "progress") {
      block.trail.querySelectorAll(".live").forEach((s) => s.classList.remove("live"));
      const step = el("div", "step live");
      step.append(el("span", "dot"), document.createTextNode(event.message));
      block.trail.append(step);
    } else if (event.kind === "plan") {
      const list = planList(event);
      if (plan) plan.replaceWith(list);
      else block.trail.before(list);
      plan = list;
    } else if (event.kind === "connect") {
      block.trail.append(connectNotice(event));
    } else if (event.kind === "sign_in") {
      block.trail.append(signInNotice(event));
      say(`Please sign in to ${event.server} with the button on the screen, so I can continue.`);
    } else if (event.kind === "done") {
      if (!wrote && event.text) {
        block.words = event.text;
        draw(block);
        say(event.text);
      }
      sayRest();
      const parts = [`${event.tool_calls} tool call${event.tool_calls === 1 ? "" : "s"}`];
      if (event.cost_usd != null) parts.push(`$${event.cost_usd.toFixed(4)}`);
      if (event.incomplete) parts.push("stopped at a limit");
      const { root } = block;
      afterWords(block, () => root.append(el("div", "meta", parts.join(" · "))));
    } else if (event.kind === "limit") {
      sayRest();
      const { root } = block;
      afterWords(block, () => root.append(limitNotice(event.message, true)));
      say(event.message);
    } else if (event.kind === "stopped") {
      const { root } = block;
      afterWords(block, () => root.append(el("div", "meta", event.message)));
    } else if (event.kind === "error") {
      block.root.append(el("div", "alert", event.message));
      say(event.message);
    } else if (event.kind === "heard") {
      const entry = unread.find((e) => e.text === event.text);
      if (entry) read(entry);
      else if (event.text) $("column").append(quoteRow(event.quote), el("div", "msg-user", event.text));
      live.muted = false;
      nextBlock();
    } else if (event.kind === "end") {
      source.close();
      working.remove();
      for (const question of questions.values()) question.settle({ over: true });
      block.trail.querySelectorAll(".live").forEach((s) => s.classList.remove("live"));
      finishRun();
      const left = [...unread];
      if (event.next) {
        if (left.length) left.forEach(read);
        else $("column").append(el("div", "msg-user", event.unread));
        follow(event.next);
      } else {
        for (const entry of left) entry.remove();
        if (event.unread && !$("message").value) {
          $("message").value = event.unread;
          resizeBox();
        }
      }
    }
    if (!["text", "done", "end"].includes(event.kind)) scrollDown();
  };
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) {
      working.remove();
      finishRun();
    }
  };
}

/** Let the person send again once a run is over. */
function finishRun() {
  state.runId = null;
  state.interject = null;
  live.question = null;
  live.muted = false;
  live.afterRun?.();
  live.afterRun = null;
  setWorking(false);
  showVoice();
  $("message").focus();
}

/**
 * Show whether the agent is working.
 * @param {boolean} working True while a run is going.
 */
function setWorking(working) {
  $("stop").hidden = !working;
  showVoice();
  $("message").placeholder = working ? "Add something while it works" : "Ask anything, or for a task in your connected tools";
}

/**
 * A notice with a tag, a title and a body.
 * @param {string} kind ``ask`` or ``sign``.
 * @param {string} tag The small label.
 * @param {string} title The heading.
 * @returns {{root: HTMLElement, body: HTMLElement}} The notice and its body.
 */
function notice(kind, tag, title) {
  const root = el("div", `notice ${kind}`);
  const head = el("div", "notice-head");
  head.append(el("span", "tag", tag), document.createTextNode(title));
  const body = el("div", "notice-body");
  root.append(head, body);
  return { root, body };
}

/**
 * The notice that asks the person before an action runs.
 * @param {{id: string, action: string, why: string, details: object, warning: string, task: string, repeat: boolean, can_for_chat: boolean}} event The approval.
 * @returns {{root: HTMLElement, settle: Function}} The notice, and what closes it once it is answered.
 */
function approvalNotice(event) {
  const n = notice("ask", "Approval", `Your assistant wants to ${event.action}`);
  if (event.task) n.body.append(el("p", "muted", `Part of: ${event.task}`));
  if (event.why) n.body.append(el("p", "", `Why: ${event.why}`));
  const details = Object.entries(event.details || {});
  if (details.length) {
    const list = el("dl", "details");
    for (const [name, value] of details) list.append(el("dt", "", name), el("dd", "", value));
    n.body.append(list);
  }
  if (event.warning) n.body.append(el("p", "warning", event.warning));
  const actions = el("div", "notice-actions");
  const result = el("div", "result");
  const forRest = event.website ? "opening websites" : event.reads_from ? `all reading from ${event.reads_from}` : event.action;
  const question = { refuse: () => reply(false, false) };

  /**
   * Show the answer instead of the buttons.
   * @param {{approved: boolean, for_chat: boolean, late: boolean, over: boolean}} answer What was decided.
   */
  const settle = (answer) => {
    if (!actions.isConnected) return;
    if (live.question === question) live.question = null;
    actions.remove();
    if (answer.over) result.textContent = "Not needed any more";
    else if (answer.late) result.textContent = "There was no answer in time, so this was not done";
    else if (!answer.approved) result.textContent = "Not allowed";
    else result.textContent = answer.for_chat ? `Allowed for the rest of this chat: ${forRest}` : "Allowed once";
    showVoice();
  };

  /**
   * Send the person's answer.
   * @param {boolean} approved Yes or no.
   * @param {boolean} forChat For the rest of the chat.
   */
  const reply = async (approved, forChat) => {
    if (live.question === question) live.question = null;
    hush();
    showVoice();
    actions.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try {
      await api(`/api/approvals/${encodeURIComponent(event.id)}`, { method: "POST", body: { approved, for_chat: forChat } });
      settle({ approved, for_chat: forChat });
    } catch (error) {
      result.textContent = error.message;
    }
  };

  actions.append(button("btn btn-primary", event.repeat ? "Do it again" : "Allow", () => reply(true, false)));
  if (event.can_for_chat) actions.append(button("btn btn-quiet", event.website ? "Allow websites in this chat" : event.reads_from ? `Allow all reading from ${event.reads_from} in this chat` : "Allow this action for the whole chat", () => reply(true, true)));
  actions.append(button("btn btn-ghost", "Don't allow", () => reply(false, false)));
  n.root.append(actions, result);
  live.question = question;
  say(`Can I ${event.action}? Please press Allow or Don't allow.`);
  showVoice();
  return { root: n.root, settle };
}

/**
 * The notice that a task stopped at a limit, with a button to carry on.
 * @param {string} text What happened, from the engine.
 * @param {boolean} canContinue Whether it is the newest message, so carrying on makes sense.
 * @returns {HTMLElement} The notice.
 */
function limitNotice(text, canContinue) {
  const n = notice("ask", "Paused", "This task is not finished yet");
  n.body.append(el("p", "", text));
  if (!canContinue) return n.root;
  n.body.append(el("p", "muted", "What it did so far is kept, so it carries on from there. Continuing starts a new limit."));
  const actions = el("div", "notice-actions");
  actions.append(button("btn btn-primary", "Continue", () => {
    if (state.runId) return;
    actions.remove();
    ask("Continue", live.on && !live.once);
  }));
  n.root.append(actions);
  return n.root;
}

/**
 * The notice that asks the person to sign in to a service the agent needs.
 * @param {{server: string, site: string, link: string}} event The sign-in.
 * @returns {HTMLElement} The notice.
 */
function signInNotice(event) {
  const n = notice("sign", "Sign-in", `Connect ${event.server} to continue`);
  n.body.append(el("p", "muted", `You sign in at ${event.site} with your own account. The assistant waits up to 10 minutes.`));
  const link = outLink("btn btn-accent", `Sign in at ${event.site}`, event.link);
  if (link) {
    const actions = el("div", "notice-actions");
    actions.append(link);
    n.root.append(actions);
  }
  return n.root;
}

/**
 * The agent's plan as a checklist.
 * @param {{tasks: {label: string, status: string, why: string}[], paused: string}} event The plan now.
 * @returns {HTMLElement} The checklist.
 */
function planList(event) {
  const words = { waiting: "Waiting", working: "Working", done: "Done", failed: "Did not work", needs_decision: "Needs your answer", skipped: "Skipped" };
  const root = el("div", "plan");
  for (const task of event.tasks) {
    const row = el("div", `plan-task is-${task.status}`);
    row.append(el("span", "plan-label", task.label), el("span", "plan-status", words[task.status] || task.status));
    if (task.why) row.append(el("span", "plan-why", task.why));
    root.append(row);
  }
  if (event.paused) root.append(el("p", "warning", event.paused));
  return root;
}

/**
 * The notice that offers a service the task needs and the person has not connected.
 * @param {{service: string, name: string, message: string}} event The suggestion.
 * @returns {HTMLElement} The notice.
 */
function connectNotice(event) {
  const n = notice("sign", "Connect", `${event.name} is not connected`);
  n.body.append(el("p", "muted", event.message));
  const actions = el("div", "notice-actions");
  actions.append(button("btn btn-accent", `Connect ${event.name}`, async () => {
    state.filter = "All";
    $("search").value = event.name;
    await showView("connections");
    const row = $("services").querySelector(`[data-key="${CSS.escape(event.service)}"]`);
    if (row) connectService(event.service, row);
  }));
  n.root.append(actions);
  return n.root;
}

/** Stop the agent's current run. */
async function stopRun() {
  if (state.runId) await api(`/api/runs/${state.runId}/stop`, { method: "POST" }).catch(() => {});
}

/** Load the services and refresh the Connections page and the chat header. */
async function loadServices() {
  state.services = await api("/api/services");
  const connected = state.services.filter((s) => s.status === "connected");
  $("connected-count").textContent = String(connected.length);
  const dots = $("chat-tools");
  dots.replaceChildren(...connected.slice(0, 5).map((s) => monogram(s.name)));
  if (connected.length > 5) dots.append(el("span", "more", `+${connected.length - 5}`));
  renderFilters();
  renderServices();
  if (!state.chatId && !state.runId && !$("view-chat").hidden) renderWelcome();
}

/** Draw the category filter. */
function renderFilters() {
  const categories = ["All", "Connected", ...new Set(state.services.map((s) => s.category))];
  const box = $("filters");
  box.replaceChildren(
    ...categories.map((c) => {
      const b = button(c === state.filter ? "active" : "", c, () => {
        state.filter = c;
        renderFilters();
        renderServices();
      });
      b.setAttribute("role", "tab");
      return b;
    }),
  );
}

/** Draw the services that match the search and filter, grouped by category. */
function renderServices() {
  const query = $("search").value.trim().toLowerCase();
  const shown = state.services.filter((s) => {
    const inFilter = state.filter === "All" || s.category === state.filter || (state.filter === "Connected" && s.status === "connected");
    return inFilter && `${s.name} ${s.about}`.toLowerCase().includes(query);
  });
  const groups = new Map();
  for (const s of shown) {
    if (!groups.has(s.category)) groups.set(s.category, []);
    groups.get(s.category).push(s);
  }
  const box = $("services");
  box.replaceChildren();
  for (const [category, items] of groups) {
    const group = el("section", "group");
    const rows = el("div", "panel rows");
    rows.append(...items.map(serviceRow));
    group.append(el("h3", "", category), rows);
    box.append(group);
  }
  if (!shown.length) box.append(el("p", "no-match", "No services match your search."));
}

/**
 * One service's row, with its state and buttons.
 * @param {{key: string, name: string, about: string, status: string, sign_in: boolean|null, custom: boolean, error: string}} s The service.
 * @returns {HTMLElement} The row.
 */
function serviceRow(s) {
  const row = el("div", "row");
  row.dataset.key = s.key;
  const text = el("div");
  const name = el("div", "row-name", s.name);
  const labels = { connected: "Connected", needs_sign_in: "Sign-in needed", off: "" };
  if (labels[s.status]) name.append(el("span", `state ${s.status}`, labels[s.status]));
  text.append(name, el("div", "row-about", s.about));
  const actions = el("div", "row-actions");
  const note = el("div", "row-note");
  note.hidden = true;
  if (s.status !== "connected") {
    const style = s.status === "needs_sign_in" ? "btn btn-primary connect" : "btn btn-quiet connect";
    const connect = button(style, s.status === "needs_sign_in" ? "Sign in" : "Connect", () => connectService(s.key, row));
    actions.append(connect);
  }
  if (s.status !== "off" || s.custom) {
    actions.append(button("btn btn-quiet", s.custom ? "Remove" : "Disconnect", async (e) => {
      e.currentTarget.disabled = true;
      await api(`/api/services/${s.key}/disconnect`, { method: "POST" }).catch((error) => alert(error.message));
      await loadServices();
    }));
  }
  row.append(monogram(s.name), text, actions, note);
  if (s.error) showNote(row, s.error, true);
  return row;
}

/**
 * Show a line under a service's row.
 * @param {HTMLElement} row The row.
 * @param {string} text What to say.
 * @param {boolean} bad Whether it is a failure.
 */
function showNote(row, text, bad) {
  const note = row.querySelector(".row-note");
  note.textContent = text;
  note.className = `row-note ${bad ? "bad" : "info"}`;
  note.hidden = false;
}

/**
 * Show what a connect attempt needs next on the service's row.
 * @param {{state: string, link?: string, message?: string}} outcome From the server.
 * @param {HTMLElement} row The service's row.
 */
function showOutcome(outcome, row) {
  const actions = row.querySelector(".row-actions");
  if (outcome.state === "sign_in") {
    const link = outLink("btn btn-accent", "Continue to sign in", outcome.link);
    if (link) {
      actions.querySelector(".connect")?.remove();
      actions.querySelector("a")?.remove();
      actions.prepend(link);
      showNote(row, "Sign in in the new tab with your own account. This page updates by itself when you are done.", false);
    }
    pollServices();
  } else if (outcome.state === "error") {
    showNote(row, outcome.message, true);
    const b = actions.querySelector(".connect");
    if (b) { b.disabled = false; b.textContent = "Try again"; }
  } else if (outcome.state === "waiting") {
    showNote(row, "Waiting for the service…", false);
    pollServices();
  }
}

/**
 * Connect a service, starting its sign-in when it needs one.
 * @param {string} key The service.
 * @param {HTMLElement} row Its row.
 */
async function connectService(key, row) {
  const b = row.querySelector(".row-actions .connect");
  if (b) { b.disabled = true; b.textContent = "Connecting…"; }
  try {
    const outcome = await api(`/api/services/${key}/connect`, { method: "POST" });
    if (outcome.state === "connected") await loadServices();
    else showOutcome(outcome, row);
  } catch (error) {
    showOutcome({ state: "error", message: error.message }, row);
  }
}

/** Refresh the services every few seconds while a sign-in is open, for up to 10 minutes. */
function pollServices() {
  if (state.polling) return;
  const until = Date.now() + 10 * 60 * 1000;
  const before = new Map(state.services.map((s) => [s.key, s.status + s.error]));
  state.polling = setInterval(async () => {
    const services = await api("/api/services").catch(() => null);
    if (!services) return;
    const changed = services.some((s) => before.get(s.key) !== s.status + s.error);
    if (changed || Date.now() > until) {
      clearInterval(state.polling);
      state.polling = null;
      await loadServices();
    }
  }, 3000);
}

/**
 * Add any MCP server by its address.
 * @param {SubmitEvent} event The form's submit.
 */
async function addCustom(event) {
  event.preventDefault();
  const error = $("custom-error");
  error.hidden = true;
  try {
    const outcome = await api("/api/custom", { method: "POST", body: { name: $("custom-name").value, url: $("custom-url").value } });
    $("custom-name").value = "";
    $("custom-url").value = "";
    state.filter = "All";
    $("search").value = "";
    await loadServices();
    const row = $("services").querySelector(`[data-key="${CSS.escape(outcome.key)}"]`);
    if (row && outcome.state !== "connected") showOutcome(outcome, row);
    row?.scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
  }
}

/** Grow the message box with its text, up to a limit. */
function resizeBox() {
  const box = $("message");
  box.style.height = "auto";
  box.style.height = `${Math.min(box.scrollHeight, 200)}px`;
}

document.addEventListener("DOMContentLoaded", () => {
  $("email-form").addEventListener("submit", (event) => {
    event.preventDefault();
    signInStep($("email-submit"), "Sending your code…", sendCode);
  });
  $("code-form").addEventListener("submit", (event) => {
    event.preventDefault();
    signInStep($("code-submit"), "Checking your code…", async () => {
      await api("/api/sign-in/code", { method: "POST", body: { code: $("auth-code").value } });
      await start();
    });
  });
  $("auth-code").addEventListener("input", () => {
    if ($("auth-code").value.replace(/\D/g, "").length === 6 && !$("code-submit").disabled) $("code-form").requestSubmit();
  });
  $("code-again").addEventListener("click", () => signInStep($("code-again"), "Sending…", sendCode));
  $("code-back").addEventListener("click", () => showCodeStep(false));
  $("nav-chat").addEventListener("click", () => showView("chat"));
  $("nav-connections").addEventListener("click", () => showView("connections"));
  $("nav-history").addEventListener("click", () => showView("history"));
  $("new-chat").addEventListener("click", newChat);
  $("logout").addEventListener("click", askToLogOut);
  $("log-out-yes").addEventListener("click", logOut);
  $("log-out-no").addEventListener("click", () => $("log-out").close());
  $("log-out").addEventListener("click", (event) => {
    if (event.target === $("log-out")) $("log-out").close();
  });
  $("composer").addEventListener("submit", send);
  $("stop").addEventListener("click", stopRun);
  $("message").addEventListener("input", resizeBox);
  $("message").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $("composer").requestSubmit();
    }
  });
  $("search").addEventListener("input", renderServices);
  $("custom-form").addEventListener("submit", addCustom);
  start().then(showSignInProblem);
});
