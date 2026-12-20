"use strict";

const LONGEST_QUOTE = 2000;

const replying = { to: "" };

/**
 * Set the part of the chat the next message replies to.
 * @param {string} text The words; empty for none.
 */
function replyTo(text) {
  replying.to = text.length > LONGEST_QUOTE ? `${text.slice(0, LONGEST_QUOTE - 1)}…` : text;
  $("reply").hidden = !text;
  $("reply-text").textContent = replying.to;
  $("reply-button").hidden = true;
}

/**
 * Take the quote for the message being sent.
 * @returns {string} The words it replies to; empty for none.
 */
function takeQuote() {
  const quote = replying.to;
  replyTo("");
  return quote;
}

/**
 * The quote a message replies to, shown above it.
 * @param {string} [quote] The words.
 * @returns {HTMLElement|string} The row; nothing to show when there is none.
 */
function quoteRow(quote = "") {
  return quote ? el("div", "msg-quote", quote) : "";
}

/** Offer Reply next to words the person selected in a message, and hide it when nothing is selected. */
function offerReply() {
  const offer = $("reply-button");
  const picked = getSelection();
  const text = picked.toString().trim();
  const inMessage = (node) => (node?.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest?.("#column .body, #column .msg-user");
  if (!text || picked.isCollapsed || !inMessage(picked.anchorNode) || !inMessage(picked.focusNode)) {
    offer.hidden = true;
    return;
  }
  const place = picked.getRangeAt(0).getBoundingClientRect();
  const view = $("messages").getBoundingClientRect();
  offer.hidden = place.bottom < view.top || place.top > view.bottom;
  const above = place.top - offer.offsetHeight - 8;
  offer.style.top = `${above > view.top ? above : Math.min(place.bottom + 8, view.bottom - 50)}px`;
  offer.style.left = `${Math.max(view.left + 8, Math.min(place.left + place.width / 2 - offer.offsetWidth / 2, view.right - offer.offsetWidth - 8))}px`;
}

/** Close the menu of a chat. */
function closeChatMenu() {
  $("chat-menu").hidden = true;
}

/**
 * Open the menu of a chat in the sidebar.
 * @param {{id: string, title: string}} chat The chat.
 * @param {HTMLElement} item Its row.
 * @param {HTMLElement} opener The button that was pressed.
 */
function showChatMenu(chat, item, opener) {
  const menu = $("chat-menu");
  const remove = button("danger", "Delete", () => askToDelete(chat));
  menu.replaceChildren(button("", "Rename", () => {
    closeChatMenu();
    renameChat(chat, item);
  }), remove);
  menu.querySelectorAll("button").forEach((b) => b.setAttribute("role", "menuitem"));
  menu.hidden = false;
  const place = opener.getBoundingClientRect();
  menu.style.left = `${Math.min(place.left, innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${Math.min(place.bottom + 4, innerHeight - 150)}px`;
  menu.querySelector("button").focus();
}

/**
 * Make sure before a chat is deleted, since it cannot come back.
 * @param {{id: string, title: string}} chat The chat.
 */
function askToDelete(chat) {
  const menu = $("chat-menu");
  const words = el("p", "", `Delete “${chat.title}”? The assistant forgets it too. This cannot be undone.`);
  const keep = button("", "Keep it", closeChatMenu);
  menu.replaceChildren(words, button("danger", "Delete", async () => {
    try {
      await api(`/api/chats/${chat.id}`, { method: "DELETE" });
    } catch (error) {
      words.textContent = error.message;
      menu.replaceChildren(words, button("", "Close", closeChatMenu));
      return;
    }
    closeChatMenu();
    if (state.chatId === chat.id) newChat();
    else await loadChats();
  }), keep);
  keep.focus();
}

/**
 * Change a chat's name in place: Enter or clicking away saves it, Escape keeps the old one.
 * @param {{id: string, title: string}} chat The chat.
 * @param {HTMLElement} item Its row.
 */
function renameChat(chat, item) {
  const box = el("input");
  box.value = chat.title;
  box.maxLength = 80;
  box.setAttribute("aria-label", "Chat name");
  let over = false;
  const finish = async (save) => {
    if (over) return;
    over = true;
    const title = box.value.trim();
    if (save && title && title !== chat.title) {
      try {
        const saved = await api(`/api/chats/${chat.id}`, { method: "PATCH", body: { title } });
        if (state.chatId === chat.id) $("chat-title").textContent = saved.title;
      } catch (error) {
        $("column").append(el("div", "alert", error.message));
      }
    }
    await loadChats();
  };
  box.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") finish(true);
    if (event.key === "Escape") finish(false);
  });
  box.addEventListener("blur", () => finish(true));
  item.replaceChildren(box);
  box.focus();
  box.select();
}

document.addEventListener("DOMContentLoaded", () => {
  document.addEventListener("selectionchange", offerReply);
  $("messages").addEventListener("scroll", offerReply);
  $("reply-button").addEventListener("mousedown", (event) => event.preventDefault());
  $("reply-button").addEventListener("click", () => {
    replyTo(getSelection().toString().trim());
    getSelection().removeAllRanges();
    $("message").focus();
  });
  $("reply-remove").addEventListener("click", () => {
    replyTo("");
    $("message").focus();
  });
  document.addEventListener("click", (event) => { if (!event.target.closest("#chat-menu, .more") && event.target.isConnected) closeChatMenu(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeChatMenu(); });
});
