"use strict";

const showing = { turn: 0 };

/**
 * Show the sample up to one of its moments.
 * @param {number} moment 0 asking, 1 planned, 2 approval, 3 pressing, 4 allowed, 5 done.
 */
function sampleMoment(moment) {
  const sample = $("sample");
  for (const part of sample.querySelectorAll("[data-from]")) part.classList.toggle("seen", moment >= Number(part.dataset.from));
  sample.classList.toggle("pressing", moment === 3);
  sample.classList.toggle("allowed", moment >= 4);
  sample.classList.toggle("finished", moment === 5);
}

/**
 * Show how much of the request is typed.
 * @param {number} letters How many letters.
 */
function sampleTyped(letters) {
  const words = $("sample-typed").textContent + $("sample-rest").textContent;
  $("sample-typed").textContent = words.slice(0, letters);
  $("sample-rest").textContent = words.slice(letters);
}

/**
 * Put the pointer on the sample.
 * @param {boolean} onButton Whether it is on the button, or waiting in the corner.
 */
function sampleHand(onButton) {
  const box = $("sample").getBoundingClientRect();
  const target = $("sample-allow").getBoundingClientRect();
  const x = onButton ? target.left - box.left + target.width / 2 : box.width - 30;
  const y = onButton ? target.top - box.top + target.height / 2 : box.height - 10;
  $("sample-hand").style.transform = `translate(${x}px, ${y}px)`;
}

/** Play the sample again and again while the sign-in page shows it. */
async function playSample() {
  const turn = ++showing.turn;
  const tasks = [...$("sample").querySelectorAll(".sample-tasks li")];
  const length = $("sample-typed").textContent.length + $("sample-rest").textContent.length;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const visible = () => turn === showing.turn && !document.hidden && $("sample").offsetParent !== null;
  if (still) {
    sampleTyped(length);
    sampleMoment(5);
    for (const task of tasks) task.classList.add("moved");
    return;
  }
  sampleHand(false);
  $("sample").classList.add("moving");
  while (visible()) {
    for (const task of tasks) task.classList.remove("moved");
    sampleMoment(0);
    for (let letters = 0; letters <= length && visible(); letters++) {
      sampleTyped(letters);
      await wait(34);
    }
    const steps = [
      [600, () => sampleMoment(1)],
      [1900, () => sampleMoment(2)],
      [1500, () => sampleHand(true)],
      [1100, () => sampleMoment(3)],
      [260, () => sampleMoment(4)],
      [450, () => sampleHand(false)],
      ...tasks.map((task) => [320, () => task.classList.add("moved")]),
      [500, () => sampleMoment(5)],
    ];
    for (const [pause, step] of steps) {
      await wait(pause);
      if (!visible()) return;
      step();
    }
    await wait(4500);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  new MutationObserver(playSample).observe($("auth"), { attributes: true, attributeFilter: ["hidden"] });
  document.addEventListener("visibilitychange", playSample);
  matchMedia("(max-width: 860px), (max-height: 679px)").addEventListener("change", playSample);
  playSample();
});
