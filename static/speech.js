"use strict";

const PIECE = 512;
const CONTEXT = 64;
const FRAMES = 4;

/**
 * Tells how likely a piece of sound holds a human voice, so a fan, typing or music is not taken for
 * talking. It is the Silero VAD network (16 kHz), worked out in the page: no sound leaves the computer.
 */
class SpeechDetector {
  /** @param {ArrayBuffer} file The network's numbers, from speech-model.bin. */
  constructor(file) {
    let at = 0;
    const next = (count) => {
      const numbers = new Float32Array(file, at, count);
      at += count * 4;
      return numbers;
    };
    this.waves = next(258 * 256);
    this.layers = [[129, 128, 1], [128, 64, 2], [64, 64, 2], [64, 128, 1]].map(([from, to, step]) => (
      { from, to, step, weight: next(to * from * 3), bias: next(to) }
    ));
    this.fromSound = next(512 * 128);
    this.fromMemory = next(512 * 128);
    this.soundBias = next(512);
    this.memoryBias = next(512);
    this.last = next(128);
    this.lastBias = next(1)[0];
    this.reset();
  }

  /** Forget the sound so far. */
  reset() {
    this.said = new Float32Array(128);
    this.kept = new Float32Array(128);
    this.before = new Float32Array(CONTEXT);
  }

  /**
   * Judge the next piece of sound.
   * @param {Float32Array} piece 512 samples at 16 kHz.
   * @returns {number} From 0 (no voice) to 1 (a voice).
   */
  chance(piece) {
    const sound = new Float32Array(CONTEXT + PIECE + CONTEXT);
    sound.set(this.before);
    sound.set(piece, CONTEXT);
    const end = CONTEXT + PIECE;
    for (let i = 0; i < CONTEXT; i++) sound[end + i] = sound[end - 2 - i];
    this.before = piece.slice(PIECE - CONTEXT);
    let frames = FRAMES;
    let values = this.tones(sound);
    for (const layer of this.layers) {
      [values, frames] = SpeechDetector.layer(layer, values, frames);
    }
    return this.remember(values);
  }

  /**
   * How strong each tone is in each of the four frames.
   * @param {Float32Array} sound The piece with what came before it.
   * @returns {Float32Array} 129 tones by four frames.
   */
  tones(sound) {
    const out = new Float32Array(129 * FRAMES);
    for (let frame = 0; frame < FRAMES; frame++) {
      for (let tone = 0; tone < 129; tone++) {
        let real = 0;
        let imaginary = 0;
        for (let i = 0; i < 256; i++) {
          const sample = sound[frame * 128 + i];
          real += sample * this.waves[tone * 256 + i];
          imaginary += sample * this.waves[(tone + 129) * 256 + i];
        }
        out[tone * FRAMES + frame] = Math.sqrt(real * real + imaginary * imaginary);
      }
    }
    return out;
  }

  /**
   * One convolution of width three, keeping only positive answers.
   * @param {object} layer Its size, step and numbers.
   * @param {Float32Array} values What goes in.
   * @param {number} frames How many frames go in.
   * @returns {[Float32Array, number]} What comes out, and how many frames.
   */
  static layer({ from, to, step, weight, bias }, values, frames) {
    const count = Math.floor((frames - 1) / step) + 1;
    const out = new Float32Array(to * count);
    for (let o = 0; o < to; o++) {
      for (let f = 0; f < count; f++) {
        let sum = bias[o];
        for (let k = 0; k < 3; k++) {
          const frame = f * step + k - 1;
          if (frame < 0 || frame >= frames) continue;
          for (let i = 0; i < from; i++) sum += weight[(o * from + i) * 3 + k] * values[i * frames + frame];
        }
        out[o * count + f] = Math.max(0, sum);
      }
    }
    return [out, count];
  }

  /**
   * Put the newest sound next to what was heard just before, and decide.
   * @param {Float32Array} values What the layers found.
   * @returns {number} From 0 to 1.
   */
  remember(values) {
    const gates = new Float32Array(512);
    for (let g = 0; g < 512; g++) {
      let sum = this.soundBias[g] + this.memoryBias[g];
      for (let i = 0; i < 128; i++) {
        sum += this.fromSound[g * 128 + i] * values[i] + this.fromMemory[g * 128 + i] * this.said[i];
      }
      gates[g] = sum;
    }
    const squash = (x) => 1 / (1 + Math.exp(-x));
    let sum = this.lastBias;
    for (let i = 0; i < 128; i++) {
      this.kept[i] = squash(gates[128 + i]) * this.kept[i] + squash(gates[i]) * Math.tanh(gates[256 + i]);
      this.said[i] = squash(gates[384 + i]) * Math.tanh(this.kept[i]);
      sum += this.last[i] * Math.max(0, this.said[i]);
    }
    return squash(sum);
  }
}

const TURN = { before: 0.35, after: 0.3, starts: 0.15, held: 2, sure: 0.18, quietest: 0.003, farther: 0.3, near: 0.45, forget: 30, other: 1.2 };

/** Finds where the person starts and stops talking, and leaves out noise and voices further away. */
class TurnFinder {
  /** @param {SpeechDetector} detector Tells a voice from a noise. */
  constructor(detector) {
    this.detector = detector;
    this.level = 0;
    this.restart();
  }

  /** Wait for the person to start talking again. */
  restart() {
    Object.assign(this, { hearing: false, recent: [], clip: [], louds: [], voiced: 0, quiet: 0, last: 0 });
  }

  /** @returns {number} How long the person has been talking, in seconds. */
  get length() {
    return this.clip.length * PIECE / 16000;
  }

  /**
   * Whether the person is talking in this piece. A TV or someone across the room is a voice too, so
   * one much quieter than the person's own does not count.
   * @param {Float32Array} piece The sound.
   * @param {number} needed How sure the detector must be.
   * @returns {boolean} True when they are.
   */
  isPerson(piece, needed) {
    const loud = Math.sqrt(piece.reduce((sum, x) => sum + x * x, 0) / piece.length);
    const voice = this.detector.chance(piece) >= needed;
    this.louds.push(voice ? loud : 0);
    this.level *= 0.5 ** (PIECE / 16000 / TURN.forget);
    if (!voice || loud < Math.max(TURN.quietest, this.level * TURN.farther)) return false;
    if (loud > this.level) this.level += (loud - this.level) * 0.2;
    return true;
  }

  /**
   * Listen to the next piece.
   * @param {Float32Array} piece 512 samples at 16 kHz.
   * @param {boolean} careful Whether the app is talking now, so a short sound should not interrupt it.
   * @param {number} pause How long a silence ends what they say, in seconds.
   * @returns {""|"started"|"ended"} What changed.
   */
  hear(piece, careful, pause) {
    const seconds = PIECE / 16000;
    if (!this.hearing) {
      const person = this.isPerson(piece, careful ? 0.7 : 0.5);
      this.recent.push(piece);
      while (this.recent.length * seconds > TURN.held) {
        this.recent.shift();
        this.louds.shift();
      }
      this.voiced = person ? this.voiced + seconds : Math.max(0, this.voiced - seconds / 2);
      if (this.voiced < (careful ? TURN.sure : TURN.starts)) return "";
      Object.assign(this, { hearing: true, clip: this.recent, recent: [], quiet: 0 });
      this.last = this.clip.length;
      return "started";
    }
    this.clip.push(piece);
    if (this.isPerson(piece, careful ? 0.6 : 0.35)) {
      this.quiet = 0;
      this.voiced += seconds;
      this.last = this.clip.length;
    } else this.quiet += seconds;
    return this.quiet >= pause ? "ended" : "";
  }

  /**
   * What the person said, without the noise after it or a quieter voice before it.
   * @returns {Float32Array[]} The sound.
   */
  said() {
    const heard = this.louds.findIndex((loud) => loud > Math.max(TURN.quietest, this.level * TURN.farther));
    const near = this.louds.findIndex((loud) => loud > this.level * TURN.near);
    const first = (near - heard) * PIECE / 16000 > TURN.other ? near : heard;
    const start = Math.max(0, first - Math.ceil(TURN.before * 16000 / PIECE));
    return this.clip.slice(start, this.last + Math.ceil(TURN.after * 16000 / PIECE));
  }
}
