"use strict";

const RATE = 16000;
const PIECE = 512;
const SIDE = 16;
const PHASES = 64;

/** Passes the microphone's sound to the page in pieces of 512 samples at 16 kHz. */
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(PIECE);
    this.filled = 0;
    this.step = sampleRate / RATE;
    this.reach = Math.ceil(SIDE * Math.max(1, this.step));
    this.sound = new Float32Array(this.reach * 2 + 8192);
    this.held = this.reach;
    this.at = this.reach;
    this.filters = Array.from({ length: PHASES }, (_, p) => this.filter(p / PHASES));
  }

  /**
   * The weights that take one sample at 16 kHz from the sound around it, without the tones too high
   * for 16 kHz, which would come back as hiss over the words.
   * @param {number} part Where it lies between two samples, from 0 to 1.
   * @returns {Float32Array} The weights.
   */
  filter(part) {
    const cut = Math.min(1, 1 / this.step) * 0.95;
    const weights = new Float32Array(this.reach * 2);
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
      const x = i - this.reach + 1 - part;
      const wave = x === 0 ? cut : Math.sin(Math.PI * x * cut) / (Math.PI * x);
      weights[i] = wave * (0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, Math.abs(x) / this.reach)));
      sum += weights[i];
    }
    return weights.map((w) => w / sum);
  }

  /**
   * Collect one block of sound.
   * @param {Float32Array[][]} inputs The microphone's channels.
   * @returns {boolean} True, to keep going.
   */
  process(inputs) {
    const samples = inputs[0][0];
    if (!samples) return true;
    this.sound.set(samples, this.held);
    this.held += samples.length;
    while (this.at + this.reach + 1 < this.held) {
      const whole = Math.floor(this.at);
      const weights = this.filters[Math.floor((this.at - whole) * PHASES)];
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += weights[i] * this.sound[whole - this.reach + 1 + i];
      this.piece[this.filled++] = sum;
      if (this.filled === PIECE) {
        this.port.postMessage(this.piece.slice());
        this.filled = 0;
      }
      this.at += this.step;
    }
    const used = Math.floor(this.at) - this.reach;
    if (used > 4096) {
      this.sound.copyWithin(0, used, this.held);
      this.held -= used;
      this.at -= used;
    }
    return true;
  }
}

registerProcessor("microphone", Microphone);
