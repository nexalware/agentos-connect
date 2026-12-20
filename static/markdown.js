"use strict";

const COPY_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.8"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg>';
const EXPAND_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5l-5 5M6.5 13.5h-4v-4M2.5 13.5l5-5"/></svg>';
const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const WRITING = /^\s{0,3}:{3,}\s*writing\b\s*(.*)$/i;
const WRITING_END = /^\s{0,3}:{3,}\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?/;
const TABLE_LINE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/**
 * Turn the agent's Markdown into safe HTML. All text is escaped; only the marks below become tags.
 * @param {string} text The agent's words, which may still be arriving.
 * @returns {string} HTML with headings, lists, tables, quotes, code and writing boxes.
 */
function markdown(text) {
  return blocks(text.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").split("\n"), 0);
}

/**
 * Turn lines into blocks.
 * @param {string[]} lines The lines.
 * @param {number} depth How deep this is inside quotes and lists.
 * @returns {string} HTML.
 */
function blocks(lines, depth) {
  let html = "";
  let words = [];
  const endWords = () => {
    if (words.length) html += `<p>${words.map(inline).join("<br>")}</p>`;
    words = [];
  };
  if (depth > 8) return `<p>${lines.map(inline).join("<br>")}</p>`;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (!line.trim()) {
      endWords();
    } else if ((m = line.match(WRITING)) && !depth) {
      endWords();
      const inside = [];
      let fence = "";
      for (i++; i < lines.length && (fence || !WRITING_END.test(lines[i])); i++) {
        const mark = lines[i].match(FENCE)?.[1];
        if (mark && !fence) fence = mark;
        else if (fence && closes(lines[i], fence)) fence = "";
        inside.push(lines[i]);
      }
      html += box("writing", m[1].trim() || "Writing", `<div class="box-body">${blocks(inside, depth + 1)}</div>`, true);
    } else if ((m = line.match(FENCE))) {
      endWords();
      const code = [];
      for (i++; i < lines.length && !closes(lines[i], m[1]); i++) code.push(lines[i]);
      html += box("code", languageName(m[2]), `<pre class="box-body"><code>${colored(code.join("\n"), m[2])}</code></pre>`, false);
    } else if ((m = line.match(HEADING))) {
      endWords();
      const tag = `h${Math.min(6, Math.max(3, m[1].length + 1))}`;
      html += `<${tag}>${inline(m[2])}</${tag}>`;
    } else if (RULE.test(line)) {
      endWords();
      html += "<hr>";
    } else if (QUOTE.test(line)) {
      endWords();
      const inside = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) inside.push(lines[i].replace(QUOTE, ""));
      i--;
      html += `<blockquote>${blocks(inside, depth + 1)}</blockquote>`;
    } else if (line.includes("|") && TABLE_LINE.test(lines[i + 1] || "") && lines[i + 1].includes("-") && cells(line).length === cells(lines[i + 1]).length) {
      endWords();
      const head = cells(line);
      const sides = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : ""));
      const row = (tag, values) => `<tr>${head.map((_, n) => `<${tag}${sides[n] ? ` class="${sides[n]}"` : ""}>${inline(values[n] || "")}</${tag}>`).join("")}</tr>`;
      let body = "";
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) body += row("td", cells(lines[i]));
      i--;
      html += `<div class="table"><table><thead>${row("th", head)}</thead><tbody>${body}</tbody></table></div>`;
    } else if (ITEM.test(line)) {
      endWords();
      const start = i;
      i = listEnd(lines, i);
      html += list(lines.slice(start, i), depth);
      i--;
    } else {
      words.push(line.trim());
    }
  }
  endWords();
  return html;
}

const coloredBefore = new Map();

/**
 * Colour code by its language, so it reads like in an editor.
 * @param {string} code The code.
 * @param {string} language The language the block names, if any.
 * @returns {string} Safe HTML; plain when the language is not known or the code is very long.
 */
function colored(code, language) {
  if (typeof hljs === "undefined" || !hljs.getLanguage(language) || code.length > 40000) return escapeHtml(code);
  const key = `${language}\n${code}`;
  let html = coloredBefore.get(key);
  if (html === undefined) {
    html = hljs.highlight(code, { language, ignoreIllegals: true }).value;
    if (coloredBefore.size > 200) coloredBefore.clear();
    coloredBefore.set(key, html);
  }
  return html;
}

/**
 * Name a code block's language for people.
 * @param {string} language E.g. `py`.
 * @returns {string} E.g. `Python`.
 */
function languageName(language) {
  const known = typeof hljs === "undefined" ? null : hljs.getLanguage(language);
  return known?.name?.split(",")[0] || language || "Code";
}

/**
 * Whether a line ends a code block.
 * @param {string} line The line.
 * @param {string} mark The marks that opened it.
 * @returns {boolean} True when it has at least as many of the same mark and nothing else.
 */
function closes(line, mark) {
  const bare = line.trim();
  return bare.length >= mark.length && [...bare].every((c) => c === mark[0]);
}

/**
 * Split a table row into its cells.
 * @param {string} line E.g. ``| a | b |``.
 * @returns {string[]} The cells.
 */
function cells(line) {
  return line.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

/**
 * Find where a list ends: at a line that is not indented, after the next blank line or at another block.
 * @param {string[]} lines All lines.
 * @param {number} at The list's first line.
 * @returns {number} The first line after it.
 */
function listEnd(lines, at) {
  const base = lines[at].match(ITEM)[1].length;
  const numbered = /\d/.test(lines[at].match(ITEM)[2]);
  let i = at + 1;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const item = line.match(ITEM);
    if (line.search(/\S/) > base) continue;
    if (item && !RULE.test(line) && /\d/.test(item[2]) === numbered) continue;
    const afterBlank = !lines[i - 1].trim();
    if (item || afterBlank || [HEADING, FENCE, QUOTE, RULE, WRITING, WRITING_END].some((r) => r.test(line))) break;
  }
  while (i > at + 1 && !lines[i - 1].trim()) i--;
  return i;
}

/**
 * Turn a list's lines into HTML, with lists and code inside its items.
 * @param {string[]} lines The list.
 * @param {number} depth How deep it is.
 * @returns {string} HTML.
 */
function list(lines, depth) {
  const first = lines[0].match(ITEM);
  const base = first[1].length;
  const items = [];
  for (const line of lines) {
    const m = line.match(ITEM);
    if (m && m[1].length <= base) items.push([m[3]]);
    else items.at(-1).push(line);
  }
  const html = items.map((item) => {
    const indent = Math.min(...item.slice(1).filter((l) => l.trim()).map((l) => l.search(/\S/)));
    const rest = item.slice(1).map((l) => l.slice(Number.isFinite(indent) ? Math.min(indent, l.search(/\S|$/)) : 0));
    const inside = blocks([item[0], ...rest], depth + 1);
    return `<li>${inside.replace(/^<p>([\s\S]*?)<\/p>/, "$1")}</li>`;
  }).join("");
  const number = Number.parseInt(first[2], 10);
  if (Number.isNaN(number)) return `<ul>${html}</ul>`;
  return `<ol${number === 1 ? "" : ` start="${number}"`}>${html}</ol>`;
}

/**
 * Style the marks inside one line.
 * @param {string} text The line.
 * @returns {string} Safe HTML with bold, italics, code and links.
 */
function inline(text) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  const link = (label, url) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  return escapeHtml(text)
    .replace(/(`+)(.+?)\1(?!`)/g, (_, marks, code) => keep(`<code>${code.trim()}</code>`))
    .replace(/\\([\\`*_{}[\]()#+.!|~>-])/g, (_, c) => keep(c))
    .replace(/!?\[([^\]]+)\]\((https?:\/\/[^\s)]+)(?:\s+&quot;.*?&quot;)?\)/g, (_, label, url) => link(styled(label), url))
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]*[^\s<).,;:!?])/g, (_, before, url) => before + link(url, url))
    .replace(/^[\s\S]*$/, styled)
    .replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)])
    .replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
}

/**
 * Style bold, italic and struck words.
 * @param {string} text Escaped text.
 * @returns {string} HTML.
 */
function styled(text) {
  return text
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])__(?=\S)(.+?)(?<=\S)__(?!\w)/g, "$1<strong>$2</strong>")
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*]*?[^\s*])\*(?![*\w])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "<del>$1</del>");
}

/**
 * Make a box with a title and buttons, for code and for writing the person will use elsewhere.
 * @param {"code"|"writing"} kind Which one.
 * @param {string} title Its title.
 * @param {string} body Its HTML.
 * @param {boolean} expands Whether it can be opened larger.
 * @returns {string} HTML.
 */
function box(kind, title, body, expands) {
  const expand = expands ? `<button type="button" class="box-button" data-box="expand" aria-label="Open larger" title="Open larger">${EXPAND_ICON}</button>` : "";
  return `<div class="box ${kind}"><div class="box-head"><span class="box-title">${escapeHtml(title)}</span>` +
    `<button type="button" class="box-button" data-box="copy" aria-label="Copy" title="Copy">${COPY_ICON}<span class="box-said">${kind === "code" ? "Copy" : ""}</span></button>${expand}</div>${body}</div>`;
}

/**
 * Copy a box: code as it is, writing with its formatting for apps that keep it.
 * @param {HTMLElement} root The box.
 * @param {HTMLElement} pressed The button.
 */
async function copyBox(root, pressed) {
  const body = root.querySelector(".box-body");
  const said = pressed.querySelector(".box-said");
  const usual = root.classList.contains("code") ? "Copy" : "";
  try {
    if (root.classList.contains("code")) {
      await navigator.clipboard.writeText(body.textContent);
    } else {
      const plain = body.innerText.trim();
      const formatted = body.cloneNode(true);
      formatted.querySelectorAll(".box-head").forEach((head) => head.remove());
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([formatted.innerHTML], { type: "text/html" }),
        "text/plain": new Blob([plain], { type: "text/plain" }),
      })]);
    }
    said.textContent = "Copied";
  } catch {
    getSelection().selectAllChildren(body);
    said.textContent = "Selected. Press Ctrl or ⌘ + C";
  }
  setTimeout(() => { said.textContent = usual; }, 2000);
}

/**
 * Open a box larger, over the page.
 * @param {HTMLElement} root The box.
 */
function openLarger(root) {
  const large = document.createElement("dialog");
  large.className = "box-large body";
  const copy = root.cloneNode(true);
  const close = copy.querySelector('[data-box="expand"]');
  copy.querySelectorAll(".writing > .box-head .box-said").forEach((said) => { said.textContent = ""; });
  close.dataset.box = "close";
  close.title = "Close";
  close.setAttribute("aria-label", "Close");
  close.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>';
  large.append(copy);
  large.addEventListener("close", () => large.remove());
  large.addEventListener("click", (event) => { if (event.target === large) large.close(); });
  document.body.append(large);
  large.showModal();
}

document.addEventListener("click", (event) => {
  const pressed = event.target.closest("[data-box]");
  if (!pressed) return;
  const root = pressed.closest(".box");
  if (pressed.dataset.box === "copy") copyBox(root, pressed);
  else if (pressed.dataset.box === "expand") openLarger(root);
  else pressed.closest("dialog").close();
});
