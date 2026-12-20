"use strict";

const person = { name: "", about: "" };

/**
 * Show who is logged in, at the bottom of the sidebar and in their menu.
 * @param {{username: string, email: string, name: string, about: string, since: number}} me From the app.
 */
function showPerson(me) {
  Object.assign(person, me);
  const shown = me.name || me.username;
  for (const id of ["me-name", "menu-name", "settings-name"]) $(id).textContent = shown;
  for (const id of ["menu-email", "settings-email"]) $(id).textContent = me.email || `@${me.username}`;
  for (const id of ["me-initial", "menu-initial", "settings-initial"]) $(id).textContent = [...shown][0].toUpperCase();
  $("account-username").textContent = me.username;
  $("account-email").textContent = me.email || "Not added";
  $("account-since").textContent = new Date(me.since * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
}

/**
 * Open or close the person's menu.
 * @param {boolean} open Whether to open it.
 */
function showMeMenu(open) {
  $("me-menu").hidden = !open;
  $("me").setAttribute("aria-expanded", String(open));
  if (open) $("menu-settings").focus();
}

/** Fill the settings page with what is saved. */
async function loadSettings() {
  showPerson(await api("/api/me"));
  $("profile-name").value = person.name;
  $("profile-about").value = person.about;
  for (const [from, to] of [["model", "settings-model"], ["voice-language", "settings-language"]]) {
    $(to).replaceChildren(...[...$(from).children].map((c) => c.cloneNode(true)));
    $(to).value = $(from).value;
  }
  document.querySelectorAll("#view-settings .said").forEach((s) => { s.textContent = ""; });
  document.querySelectorAll("#view-settings form").forEach((f) => { if (f.id !== "profile-form") f.reset(); });
  for (const id of ["delete-chats-sure", "delete-account-form"]) $(id).hidden = true;
}

/**
 * Do one thing on the settings page and say how it went next to its button.
 * @param {string} id The place for the words.
 * @param {() => Promise<string>} work What to do; returns the words for when it worked.
 */
async function settle(id, work) {
  const said = $(id);
  said.className = "said";
  said.textContent = "One moment…";
  try {
    said.textContent = await work();
  } catch (error) {
    said.className = "said bad";
    said.textContent = error.message;
  }
}

/**
 * Show or hide a part of the settings page.
 * @param {string} id The part.
 */
function unfold(id) {
  $(id).hidden = !$(id).hidden;
  if (!$(id).hidden) $(id).querySelector("input, button").focus();
}

document.addEventListener("DOMContentLoaded", () => {
  $("me").addEventListener("click", () => showMeMenu($("me-menu").hidden));
  document.addEventListener("click", (event) => { if (!event.target.closest("#me, #me-menu")) showMeMenu(false); });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || $("me-menu").hidden) return;
    showMeMenu(false);
    $("me").focus();
  });
  for (const [id, view] of [["menu-settings", "settings"], ["menu-connections", "connections"], ["menu-history", "history"]]) {
    $(id).addEventListener("click", () => {
      showMeMenu(false);
      showView(view);
    });
  }
  $("profile-form").addEventListener("submit", (event) => {
    event.preventDefault();
    settle("profile-said", async () => {
      showPerson(await api("/api/me", { method: "PATCH", body: { name: $("profile-name").value, about: $("profile-about").value } }));
      return "Saved. New messages will use it.";
    });
  });
  for (const [from, to] of [["settings-model", "model"], ["settings-language", "voice-language"]]) {
    $(from).addEventListener("change", () => {
      $(to).value = $(from).value;
      $(to).dispatchEvent(new Event("change"));
    });
  }
  $("others-out").addEventListener("click", () => settle("others-said", async () => {
    const { ended } = await api("/api/me/log-out-others", { method: "POST" });
    return ended ? `Logged out on ${ended} other ${ended === 1 ? "device" : "devices"}.` : "You are not logged in anywhere else.";
  }));
  $("delete-chats").addEventListener("click", () => unfold("delete-chats-sure"));
  $("delete-chats-no").addEventListener("click", () => unfold("delete-chats-sure"));
  $("delete-chats-yes").addEventListener("click", () => settle("delete-chats-said", async () => {
    await api("/api/chats", { method: "DELETE" });
    $("delete-chats-sure").hidden = true;
    forgetOpenChat();
    await loadChats();
    return "All your chats are deleted.";
  }));
  $("delete-account").addEventListener("click", () => {
    unfold("delete-account-form");
    if ($("delete-account-form").hidden) return;
    settle("delete-account-said", async () => {
      const { in_terminal: inTerminal } = await api("/api/me/delete-code", { method: "POST" });
      return inTerminal ? "Your code is in the terminal where the app runs." : `We sent a code to ${person.email}.`;
    });
  });
  $("delete-account-no").addEventListener("click", () => unfold("delete-account-form"));
  $("delete-account-form").addEventListener("submit", (event) => {
    event.preventDefault();
    settle("delete-account-said", async () => {
      await api("/api/me/delete", { method: "POST", body: { code: $("delete-code").value } });
      localStorage.clear();
      location.reload();
      return "Your account is deleted.";
    });
  });
});
