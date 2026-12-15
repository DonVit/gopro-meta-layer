import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const sampleRate = 48_000;
const bars = 4;
const tau = 2 * Math.PI;

const instruments = {
  kick: { attack: 0.004, release: 0.035, tone: t =>
    Math.sin(tau * (44 * t + 3.1 * (1 - Math.exp(-30 * t)))) * Math.exp(-13 * t) },
  snare: { attack: 0.003, release: 0.04, tone: (t, phase, noise) =>
    (0.76 * noise() + 0.24 * Math.sin(tau * 180 * t)) * Math.exp(-21 * t) },
  hat: { attack: 0.001, release: 0.016, tone: (t, phase, noise) =>
    0.65 * (noise() - noise()) * Math.exp(-31 * t) },
  bass: { attack: 0.012, release: 0.046, tone: (t, phase) =>
    0.8 * Math.sin(phase) + 0.17 * Math.sin(phase * 2) + 0.08 * Math.sin(phase * 3) },
  guitar: { attack: 0.006, release: 0.052, tone: (t, phase, noise) => {
    const string = Math.sin(phase) + 0.52 * Math.sin(phase * 2) + 0.25 * Math.sin(phase * 3) + 0.12 * Math.sin(phase * 5);
    const pick = 0.17 * noise() * Math.exp(-90 * t);
    return Math.tanh((string * Math.exp(-2.7 * t) + pick) * 2.7) * 0.64;
  } },
  synth: { attack: 0.014, release: 0.04, tone: (t, phase) =>
    0.57 * Math.sin(phase) + 0.27 * Math.sin(phase * 3) + 0.12 * Math.sin(phase * 5) },
  keys: { attack: 0.009, release: 0.09, tone: (t, phase) =>
    (0.72 * Math.sin(phase) + 0.21 * Math.sin(phase * 2) * Math.exp(-8 * t) +
      0.15 * Math.sin(phase * 3) * Math.exp(-14 * t)) * Math.exp(-3.8 * t) },
  pad: { attack: 0.36, release: 0.7, tone: (t, phase) =>
    (0.54 * Math.sin(phase) + 0.3 * Math.sin(phase * 1.004) + 0.12 * Math.sin(phase * 2)) *
    (0.82 + 0.18 * Math.sin(tau * 0.63 * t)) },
};

const arrangements = {
  rock: {
    bpm: 132,
    roots: [40, 43, 38, 45],
    score(note, root, bar, drums) {
      drums([0, 1.5, 2, 2.75, 3.5], [1, 3]);
      const strikes = [0, 0.5, 1, 1.5, 2, 2.75, 3, 3.5];
      for (const [index, beat] of strikes.entries()) {
        const chord = root + (index === 5 ? 7 : 0);
        const length = index % 2 === 0 ? 0.43 : 0.26;
        for (const [string, interval] of [0, 7, 12].entries()) {
          const offset = string * 0.014;
          note('guitar', beat + offset, length, chord + 12 + interval, 0.13, -0.55);
          note('guitar', beat + offset + 0.026, length, chord + 12 + interval, 0.105, 0.56);
        }
        note('bass', beat, length + 0.035, chord - 12, 0.22);
      }
      for (const [index, interval] of (bar % 2 ? [12, 10, 7, 5] : [7, 10, 12, 14]).entries()) {
        note('guitar', 2 + index * 0.5, 0.42, root + 24 + interval, 0.105, 0.18);
      }
      if (bar === bars - 1) note('snare', 3.75, 0.15, 48, 0.14);
    },
  },
  electronic: {
    bpm: 124,
    roots: [45, 41, 48, 43],
    score(note, root, bar, drums) {
      drums([0, 1, 2, 3], [1, 3]);
      for (const [index, interval] of [0, 12, 7, 12, 0, 7, 12, 7].entries()) {
        note('synth', 0.22 + index / 2, 0.24, root - 12 + interval, 0.24, -0.13);
      }
      for (const [index, interval] of [7, 12, 15, bar % 2 ? 19 : 12].entries()) {
        note('keys', 0.5 + index, 0.48, root + 24 + interval, 0.17, 0.26);
      }
    },
  },
  'hip-hop': {
    bpm: 92,
    roots: [43, 39, 46, 41],
    score(note, root, bar, drums) {
      drums(bar % 2 ? [0, 0.75, 2.5] : [0, 1.75, 2.75], [1, 3], 0.07);
      for (const beat of [0, 1.5, 2.5]) note('bass', beat, 0.68, root - 12, 0.31);
      for (const [index, interval] of [0, 7, 15, 17].entries()) {
        note('keys', 0.12 + index * 0.72, 0.77, root + 12 + interval, 0.21, index % 2 ? 0.26 : -0.26);
      }
    },
  },
  ambient: {
    bpm: 72,
    roots: [48, 43, 45, 41],
    score(note, root, bar) {
      for (const [index, interval] of [0, 7, 12, 14].entries()) {
        note('pad', index * 0.08, 4.3, root + interval, 0.16, index % 2 ? 0.5 : -0.5);
      }
      const melody = bar % 2 ? [19, 24, 21] : [24, 26, 19];
      for (const [index, interval] of melody.entries()) {
        const beat = 0.65 + index * 1.12;
        note('keys', beat, 1.55, root + interval, 0.135, -0.24);
        note('keys', beat + 0.43, 1.1, root + interval, 0.045, 0.5);
      }
    },
  },
};

export const musicStyles = Object.freeze(Object.keys(arrangements));

export function makeMusicLoop(style) {
  if (!musicStyles.includes(style)) throw new Error(`Unknown music style: ${style}`);
  const { bpm, roots, score } = arrangements[style];
  const beatSeconds = 60 / bpm;
  const frames = Math.round(bars * 4 * beatSeconds * sampleRate);
  const mix = new Float32Array(frames * 2);
  let seed = 243_981;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };

  function addNote(name, beat, length, pitch, gain, pan = 0) {
    const { attack, release, tone } = instruments[name];
    const first = Math.round(beat * beatSeconds * sampleRate);
    const duration = length * beatSeconds;
    const count = Math.ceil(duration * sampleRate);
    const radiansPerSample = tau * 440 * 2 ** ((pitch - 69) / 12) / sampleRate;
    const left = gain * Math.sqrt((1 - pan) / 2);
    const right = gain * Math.sqrt((1 + pan) / 2);
    for (let index = 0; index < count; index++) {
      const time = index / sampleRate;
      const envelope = Math.min(1, time / attack, (duration - time) / release);
      const value = tone(time, index * radiansPerSample, noise) * envelope;
      // Fold tails into the beginning to keep the loop continuous.
      const channel = 2 * ((first + index) % frames);
      mix[channel] += value * left;
      mix[channel + 1] += value * right;
    }
  }

  for (const [bar, root] of roots.entries()) {
    const note = (name, beat, ...args) => addNote(name, bar * 4 + beat, ...args);
    const drums = (kicks, snares, swing = 0) => {
      for (const beat of kicks) note('kick', beat, 0.44, 36, 0.71);
      for (const beat of snares) note('snare', beat, 0.34, 38, 0.35, -0.06);
      for (let index = 0; index < 8; index++) {
        note('hat', index / 2 + (index % 2 ? swing : 0), 0.18, 42, index % 2 ? 0.18 : 0.11, 0.32);
      }
    };
    score(note, root, bar, drums);
  }

  let peak = 0;
  for (const sample of mix) peak = Math.max(peak, Math.abs(sample));
  const scale = 0.82 * 32767 / peak;
  const bytes = mix.length * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  for (const [index, sample] of mix.entries()) wav.writeInt16LE(Math.round(sample * scale), 44 + index * 2);
  return { wav, frames, sampleRate };
}

export async function prepareMusic(style, directory, signal) {
  signal.throwIfAborted();
  const { wav, frames, sampleRate } = makeMusicLoop(style);
  const file = 'music.wav';
  await writeFile(path.join(directory, file), wav, { signal });
  return { file, frames, sampleRate };
}
