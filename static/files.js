"use strict";

const FILES = { most: 3000, bytes: 25 * 1024 * 1024, one: 1024 * 1024, document: 15 * 1024 * 1024, batch: 2 * 1024 * 1024, together: 200, uploads: 5 };
const JUNK_FOLDERS = new Set([
  ".git", "node_modules", ".venv", "venv", "env", "__pycache__", "dist", "build", "out", "target", ".next", ".nuxt", ".cache", ".idea", ".vscode",
  ".gradle", ".terraform", ".mypy_cache", ".pytest_cache", ".ruff_cache", "coverage", "Pods", "DerivedData", ".nexalware",
]);
const JUNK_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
const SECRET_FILE = /^(\.env(\..+)?|.+\.env|\.netrc|\.pgpass|\.npmrc|\.pypirc|\.htpasswd|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|service[-_]?account.*\.json|.+\.(pem|key|p12|pfx|jks|keystore|ppk|tfstate|tfvars))$/i;
const EXAMPLE_FILE = /\.(example|sample|template)$/i;
const DOCUMENT = /\.(pdf|docx)$/i;

const uploads = { waiting: [] };

/**
 * Whether a file is in a folder of downloaded or built things, which nobody wrote.
 * @param {string} path E.g. `shop/node_modules/x/index.js`.
 * @returns {boolean} True when it is.
 */
function isJunk(path) {
  const parts = path.split("/");
  return JUNK_FILES.has(parts.at(-1)) || parts.slice(0, -1).some((part) => JUNK_FOLDERS.has(part));
}

/**
 * Whether a file's name says it holds passwords or keys.
 * @param {string} path The file.
 * @returns {boolean} True for `.env`, not for `.env.example`.
 */
function holdsSecrets(path) {
  const name = path.split("/").at(-1);
  return SECRET_FILE.test(name) && !EXAMPLE_FILE.test(name);
}

/**
 * Read a file as text.
 * @param {File} file The file.
 * @returns {Promise<string|null>} Its text; null when it is not plain text.
 */
async function textOf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.subarray(0, 8000).includes(0)) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

/**
 * Find every file in a dropped folder, without opening folders of downloaded things.
 * @param {FileSystemEntry} entry The folder or file.
 * @param {{path: string, file: File}[]} found Where they are added.
 */
async function filesIn(entry, found) {
  if (found.length > FILES.most * 2) return;
  const path = entry.fullPath.replace(/^\//, "");
  if (entry.isFile) {
    found.push({ path, file: await new Promise((done, failed) => { entry.file(done, failed); }) });
    return;
  }
  if (JUNK_FOLDERS.has(entry.name)) return;
  const reader = entry.createReader();
  for (;;) {
    const some = await new Promise((done, failed) => { reader.readEntries(done, failed); });
    if (!some.length) return;
    for (const inside of some) await filesIn(inside, found);
  }
}

/**
 * Add chosen files to the next message: pictures to look at, the rest to read.
 * @param {File[]} files What the person chose, dropped or pasted.
 */
async function addFiles(files) {
  const pictures = files.filter((f) => f.type.startsWith("image/") && f.type !== "image/svg+xml");
  const others = files.filter((f) => !pictures.includes(f));
  await Promise.all([
    pictures.length ? addPictures(pictures) : null,
    others.length ? upload("", others.map((file) => ({ path: file.name, file }))) : null,
  ]);
}

/**
 * Add a folder the person chose.
 * @param {File[]} files Every file in it.
 */
async function addFolder(files) {
  const found = files.map((file) => ({ path: file.webkitRelativePath || file.name, file }));
  if (found.length) await upload(found[0].path.split("/")[0], found);
}

/**
 * Send files to the app for the next message, leaving out what should not go.
 * @param {string} name The folder's name; empty for single files.
 * @param {{path: string, file: File}[]} found The files.
 */
async function upload(name, found) {
  if (uploads.waiting.length >= FILES.uploads) {
    pictureProblem("That is a lot for one message. Send these first, then add more.");
    return;
  }
  const item = { id: "", name: name || (found.length === 1 ? found[0].path : "Files"), folder: Boolean(name), count: 0, ready: false, gone: false };
  const left = { secret: [], other: [], large: [] };
  const problems = [];
  uploads.waiting.push(item);
  showUploads();
  try {
    const wanted = found.filter(({ path, file }) => {
      if (isJunk(path)) return false;
      if (holdsSecrets(path)) left.secret.push(path);
      else if (!DOCUMENT.test(path) && file.size > FILES.one) left.large.push(path);
      else return true;
      return false;
    });
    if (wanted.length > FILES.most) throw new Error(`That folder has more than ${FILES.most.toLocaleString()} files. Add only the part you want to ask about.`);
    item.id = (await api("/api/uploads", { method: "POST", body: { name } })).id;
    let batch = [];
    let size = 0;
    let all = 0;
    const flush = async () => {
      if (!batch.length) return;
      const { added } = await api(`/api/uploads/${item.id}/files`, { method: "POST", body: { files: batch } });
      item.count += added;
      batch = [];
      size = 0;
      showUploads();
    };
    for (const { path, file } of wanted) {
      if (item.gone) return;
      if (DOCUMENT.test(path)) {
        try {
          item.count += await addDocument(item.id, path, file);
          item.only = path;
        } catch (error) {
          if (error.status === 404) throw error;
          problems.push(`${path}: ${error.message}`);
        }
        continue;
      }
      const text = await textOf(file);
      if (text === null) {
        left.other.push(path);
        continue;
      }
      all += file.size;
      if (all > FILES.bytes) throw new Error("That is more than 25 MB. Add only the part you want to ask about.");
      if (batch.length && (batch.length >= FILES.together || size + file.size > FILES.batch)) await flush();
      batch.push({ path, text });
      item.only = path;
      size += file.size;
    }
    if (item.gone) return;
    await flush();
    if (!item.count && !problems.length) throw new Error(left.secret.length ? `I did not add ${left.secret[0]}, because files like that hold passwords or keys.` : "There is nothing there I can read. I can read plain text, code, PDF and Word files, and pictures.");
    item.ready = item.count > 0;
    if (!item.folder && item.count === 1) item.name = item.only;
  } catch (error) {
    if (!item.gone) problems.unshift(error instanceof DOMException ? "Your browser could not read those files. Please add them again." : error.message);
    item.ready = false;
  }
  if (item.gone) return;
  if (!item.ready) removeUpload(item);
  for (const problem of problems.slice(0, 3)) pictureProblem(problem);
  if (item.ready) item.left = leftOut(left);
  showUploads();
}

/**
 * Say what was not added, so nobody thinks it was.
 * @param {{secret: string[], other: string[], large: string[]}} left The files, by reason.
 * @returns {string} One line; empty when everything was added.
 */
function leftOut(left) {
  const name = (path) => path.split("/").at(-1);
  const parts = [];
  if (left.secret.length) parts.push(`${left.secret.slice(0, 2).map(name).join(", ")}${left.secret.length > 2 ? ` and ${left.secret.length - 2} more` : ""} (may hold passwords)`);
  if (left.other.length) parts.push(left.other.length === 1 ? `${name(left.other[0])} (not text)` : `${left.other.length} files that are not text`);
  if (left.large.length) parts.push(left.large.length === 1 ? `${name(left.large[0])} (over 1 MB)` : `${left.large.length} files over 1 MB`);
  return parts.length ? `Not added: ${parts.join(", ")}` : "";
}

/**
 * Add a PDF or Word document.
 * @param {string} id The upload.
 * @param {string} path Its place and name.
 * @param {File} file The document.
 * @returns {Promise<number>} 1 when it was added.
 */
async function addDocument(id, path, file) {
  if (file.size > FILES.document) throw new Error("This document is over 15 MB.");
  const response = await fetch(`/api/uploads/${id}/document?path=${encodeURIComponent(path)}`, {
    method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Connect": "1" }, body: file, credentials: "same-origin",
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(answer.detail || "It could not be added. Please try again."), { status: response.status });
  return answer.added;
}

/**
 * Take back files that were not sent yet.
 * @param {object} item The upload.
 */
function removeUpload(item) {
  item.gone = true;
  uploads.waiting = uploads.waiting.filter((u) => u !== item);
  if (item.id) api(`/api/uploads/${item.id}`, { method: "DELETE" }).catch(() => {});
  showUploads();
}

/** Show the files and folders that go with the next message. */
function showUploads() {
  const row = $("uploads");
  row.hidden = !uploads.waiting.length;
  row.replaceChildren(...uploads.waiting.map((item) => {
    const chip = uploadChip({ name: item.name, folder: item.folder, files: item.count }, item.ready ? "" : "Adding…", item.left);
    const remove = button("", "×", () => removeUpload(item));
    remove.setAttribute("aria-label", `Remove ${item.name}`);
    chip.append(remove);
    return chip;
  }));
}

/**
 * One folder or group of files.
 * @param {{name: string, folder: boolean, files: number}} what It.
 * @param {string} [state] What is happening to it, instead of how many files it has.
 * @param {string} [note] What was left out.
 * @returns {HTMLElement} The chip.
 */
function uploadChip({ name, folder, files }, state = "", note = "") {
  const chip = el("div", `upload ${folder ? "folder" : "file"}`);
  const words = el("div", "upload-words");
  const count = `${files.toLocaleString()} ${files === 1 ? "file" : "files"}`;
  words.append(el("strong", "", name || "Files"), el("small", "", state ? `${state}${files ? ` ${count}` : ""}` : folder || files > 1 ? count : "Ready to read"));
  if (note) words.append(el("small", "upload-left", note));
  chip.append(words);
  return chip;
}

/**
 * The files of a message, shown above it.
 * @param {{name: string, folder: boolean, files: number}[]} [list] They.
 * @returns {HTMLElement|string} The row; nothing to show when there are none.
 */
function uploadRow(list = []) {
  if (!list.length) return "";
  const row = el("div", "msg-uploads");
  row.append(...list.map((what) => uploadChip(what)));
  return row;
}

/**
 * Take the files for the message being sent.
 * @returns {{ids: string[], shown: object[]}|null} Their ids and how to show them; null while some are still being added.
 */
function takeUploads() {
  if (uploads.waiting.some((u) => !u.ready)) return null;
  const taken = uploads.waiting;
  uploads.waiting = [];
  showUploads();
  return { ids: taken.map((u) => u.id), shown: taken.map((u) => ({ name: u.name, folder: u.folder, files: u.count })) };
}

/**
 * Open or close the choice between files and a folder.
 * @param {boolean} open Whether to open it.
 */
function showAddMenu(open) {
  $("add-menu").hidden = !open;
  $("add").setAttribute("aria-expanded", String(open));
  if (open) $("add-files").focus();
}

document.addEventListener("DOMContentLoaded", () => {
  $("add").addEventListener("click", () => showAddMenu($("add-menu").hidden));
  for (const [choice, input] of [["add-files", "file-input"], ["add-folder", "folder-input"]]) {
    $(choice).addEventListener("click", () => {
      showAddMenu(false);
      $(input).click();
    });
  }
  $("file-input").addEventListener("change", (event) => {
    addFiles([...event.target.files]);
    event.target.value = "";
  });
  $("folder-input").addEventListener("change", (event) => {
    addFolder([...event.target.files]);
    event.target.value = "";
  });
  document.addEventListener("click", (event) => { if (!event.target.closest(".add-box")) showAddMenu(false); });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || $("add-menu").hidden) return;
    showAddMenu(false);
    $("add").focus();
  });
});
