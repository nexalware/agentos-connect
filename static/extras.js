"use strict";

const LONGEST_SIDE = 2000;
const MOST_PICTURES = 4;
const MODEL_KEY = "connect-model";

const adding = { pictures: [], more: null };

/**
 * The person's time zone, so the assistant knows what today is for them.
 * @returns {string} E.g. `Africa/Lagos`.
 */
function timeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
}

/** Fill the list of models, keeping the one the person chose last. */
async function loadModels() {
  const { models, own } = await api("/api/models");
  const list = $("model");
  const chosen = localStorage.getItem(MODEL_KEY) || "";
  const first = el("option", "", own ? `${own} (usual)` : "Automatic");
  first.value = "";
  list.replaceChildren(first);
  const groups = new Map();
  for (const m of models) {
    if (!groups.has(m.group)) {
      const group = el("optgroup");
      group.label = m.group;
      groups.set(m.group, group);
      list.append(group);
    }
    const option = el("option", "", m.sees ? m.name : `${m.name} (no pictures)`);
    option.value = m.model;
    groups.get(m.group).append(option);
  }
  list.value = models.some((m) => m.model === chosen) ? chosen : "";
}

/**
 * Make a picture smaller and drop what it hides, such as where it was taken.
 * @param {File} file The picture.
 * @returns {Promise<Blob>} A JPEG the models read well.
 */
async function smaller(file) {
  const picture = await createImageBitmap(file);
  const scale = Math.min(1, LONGEST_SIDE / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(32, Math.round(picture.width * scale));
  canvas.height = Math.max(32, Math.round(picture.height * scale));
  const pen = canvas.getContext("2d");
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, Math.round(picture.width * scale), Math.round(picture.height * scale));
  return new Promise((done, failed) => {
    canvas.toBlob((blob) => (blob ? done(blob) : failed(new Error("empty"))), "image/jpeg", 0.9);
  });
}

/**
 * Add pictures to the next message.
 * @param {Iterable<File>} files What the person chose, dropped or pasted.
 */
async function addPictures(files) {
  for (const file of files) {
    if (adding.pictures.length >= MOST_PICTURES) {
      pictureProblem(`You can add ${MOST_PICTURES} pictures to one message. Send these first.`);
      return;
    }
    const item = { id: "" };
    adding.pictures.push(item);
    showPictures();
    try {
      const body = await smaller(file);
      const response = await fetch("/api/pictures", { method: "POST", headers: { "Content-Type": "image/jpeg", "X-Connect": "1" }, body, credentials: "same-origin" });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(answer.detail || "That picture could not be added. Please try again.");
      item.id = answer.id;
    } catch (error) {
      adding.pictures = adding.pictures.filter((p) => p !== item);
      pictureProblem(error instanceof DOMException ? "That picture could not be opened. Try a PNG or JPEG." : error.message);
    }
    showPictures();
  }
}

/**
 * Whether the person is looking at a chat, where pictures can be added.
 * @returns {boolean} False on the other pages and before logging in.
 */
function chatIsOpen() {
  return $("auth").hidden && !$("view-chat").hidden;
}

/**
 * Whether what is being dragged can hold a picture: a file, or something from a web page.
 * @param {DragEvent} event The drag.
 * @returns {boolean} False for plain text, which goes into the box as usual.
 */
function mayHoldPictures(event) {
  const types = event.dataTransfer?.types || [];
  return types.includes("Files") || types.includes("text/uri-list");
}

/**
 * Add what was dropped: files, folders, or a picture from another website, which may come as its address only.
 * @param {DataTransfer} data What the browser gives.
 */
async function dropped(data) {
  $("message").focus();
  const files = [...data.files];
  const folders = [...data.items].map((i) => i.webkitGetAsEntry?.()).filter((entry) => entry?.isDirectory);
  if (folders.length) {
    const names = new Set(folders.map((f) => f.name));
    const adds = folders.map(async (folder) => {
      const found = [];
      await filesIn(folder, found);
      await upload(folder.name, found);
    });
    const single = files.filter((f) => !names.has(f.name));
    if (single.length) adds.push(addFiles(single));
    return Promise.all(adds).catch(() => pictureProblem("Your browser could not read that folder. Use the + button and choose Folder."));
  }
  if (files.length) return addFiles(files);
  const page = new DOMParser().parseFromString(data.getData("text/html"), "text/html");
  const link = data.getData("text/uri-list").split("\n").find((l) => l && !l.startsWith("#"))?.trim() || "";
  const address = page.querySelector("img")?.src || (/\.(png|jpe?g|gif|webp)([?#]|$)/i.test(link) ? link : "");
  if (!address) {
    $("message").setRangeText(link, $("message").selectionStart, $("message").selectionEnd, "end");
    resizeBox();
    return undefined;
  }
  try {
    return await addPictures([await pictureAt(address)]);
  } catch (error) {
    return pictureProblem(error.message);
  }
}

/**
 * Get a picture from its address.
 * @param {string} address A web address, or the picture itself written as a `data:` address.
 * @returns {Promise<File>} The picture.
 */
async function pictureAt(address) {
  const inside = address.match(/^data:(image\/[\w.+-]+);base64,(.+)$/s);
  if (inside) return new File([Uint8Array.from(atob(inside[2]), (c) => c.charCodeAt(0))], "picture", { type: inside[1] });
  const own = new URL(address).origin === location.origin;
  const response = own ? await fetch(address, { credentials: "same-origin" }) : await fetch("/api/pictures/from-web", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Connect": "1" }, credentials: "same-origin",
    body: JSON.stringify({ address: address.replace(/^http:/, "https:") }),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || "That picture could not be added. Copy it and paste it here instead.");
  const blob = await response.blob();
  return new File([blob], "picture", { type: blob.type });
}

/**
 * Say why a picture was not added.
 * @param {string} text What happened and what to do.
 */
function pictureProblem(text) {
  $("column").append(el("div", "alert", text));
  scrollDown();
}

/** Show the pictures that go with the next message. */
function showPictures() {
  const row = $("pictures");
  row.hidden = !adding.pictures.length;
  row.replaceChildren(...adding.pictures.map((item) => {
    const tile = el("div", "picture", item.id ? "" : "Adding…");
    if (!item.id) return tile;
    const remove = button("", "×", () => {
      adding.pictures = adding.pictures.filter((p) => p !== item);
      showPictures();
    });
    remove.setAttribute("aria-label", "Remove picture");
    tile.append(pictureOf(item.id), remove);
    return tile;
  }));
}

/**
 * One picture of the person's.
 * @param {string} id The picture.
 * @returns {HTMLImageElement} It.
 */
function pictureOf(id) {
  const image = el("img");
  image.src = `/api/pictures/${encodeURIComponent(id)}`;
  image.alt = "Your picture";
  image.onload = scrollDown;
  return image;
}

/**
 * The pictures of a message, shown above it.
 * @param {string[]} [ids] The pictures.
 * @returns {HTMLElement|string} The row; nothing to show when there are none.
 */
function pictureRow(ids = []) {
  if (!ids.length) return "";
  const row = el("div", "msg-pictures");
  row.append(...ids.map(pictureOf));
  return row;
}

/**
 * Take the pictures for the message being sent.
 * @returns {string[]|null} Their ids; null while one is still being added.
 */
function takePictures() {
  if (adding.pictures.some((p) => !p.id)) return null;
  const ids = adding.pictures.map((p) => p.id);
  adding.pictures = [];
  showPictures();
  return ids;
}

/**
 * Show what the assistant did, newest first.
 * @param {number} [before] Only older than this moment, to add to what is shown.
 */
async function loadHistory(before) {
  const box = $("history");
  const { actions, more } = await api(`/api/history${before ? `?before=${before}` : ""}`);
  if (!before) box.replaceChildren();
  if (!before && !actions.length) box.append(el("p", "no-match", "Nothing yet. What the assistant does in your tools will be listed here."));
  for (const action of actions) {
    const when = new Date(action.when * 1000);
    const day = when.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
    let group = box.lastElementChild;
    if (group?.dataset.day !== day) {
      group = el("section");
      group.dataset.day = day;
      group.append(el("h3", "", day), el("div", "panel rows"));
      box.append(group);
    }
    group.lastElementChild.append(pastAction(action, when));
  }
  adding.more = more;
  $("history-more").hidden = !more;
}

/**
 * One past action, which opens to show exactly what was sent.
 * @param {object} action From the app.
 * @param {Date} when When it was asked for.
 * @returns {HTMLElement} The row.
 */
function pastAction(action, when) {
  const root = el("details", "past");
  const summary = el("summary");
  const what = el("div", "past-what", action.what);
  what.append(el("small", "", [action.who, action.chat_title].filter(Boolean).join(" · ")));
  summary.append(
    el("time", "", when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })),
    what,
    el("span", `outcome ${action.status}`, action.outcome),
  );
  root.append(summary);
  const list = el("dl", "details");
  for (const [name, value] of Object.entries(action.details)) list.append(el("dt", "", name), el("dd", "", value));
  root.append(list.children.length ? list : el("p", "details muted", "Nothing was sent with it."));
  if (action.chat) root.append(button("btn-text", "Open the chat", () => openChat(action.chat, action.chat_title)));
  return root;
}

document.addEventListener("DOMContentLoaded", () => {
  $("model").addEventListener("change", () => localStorage.setItem(MODEL_KEY, $("model").value));
  document.addEventListener("paste", (event) => {
    const files = [...event.clipboardData.files];
    if (!files.length || !chatIsOpen()) return;
    event.preventDefault();
    addFiles(files);
    $("message").focus();
  });
  let inside = 0;
  const showDrop = (on) => {
    if (!on) inside = 0;
    $("drop-here").hidden = !on || !chatIsOpen();
  };
  document.addEventListener("dragenter", (event) => {
    if (!mayHoldPictures(event)) return;
    inside++;
    showDrop(true);
  });
  document.addEventListener("dragleave", (event) => {
    if (mayHoldPictures(event) && --inside <= 0) showDrop(false);
  });
  document.addEventListener("dragover", (event) => { if (mayHoldPictures(event)) event.preventDefault(); });
  document.addEventListener("drop", (event) => {
    if (!mayHoldPictures(event)) return;
    event.preventDefault();
    showDrop(false);
    if (chatIsOpen()) dropped(event.dataTransfer);
  });
  $("history-more").addEventListener("click", () => loadHistory(adding.more));
});
