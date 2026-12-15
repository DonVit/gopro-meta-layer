import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeMusicLoop, musicStyles } from '../src/music.js';

test('each documented music style generates a distinct, audible stereo PCM loop', () => {
  const hashes = new Set();
  for (const style of musicStyles) {
    const { wav, frames, sampleRate } = makeMusicLoop(style);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt16LE(22), 2);
    assert.equal(wav.readUInt32LE(24), 48_000);
    assert.equal(sampleRate, 48_000);
    assert.equal(wav.readUInt32LE(40), frames * 4);
    assert.equal(wav.length, 44 + frames * 4);
    let energy = 0;
    for (let offset = 44; offset < wav.length; offset += 16) {
      energy += (wav.readInt16LE(offset) / 32768) ** 2;
    }
    assert.ok(energy / Math.ceil(frames / 4) > 0.001);
    hashes.add(createHash('sha256').update(wav).digest('hex'));
  }
  assert.equal(hashes.size, musicStyles.length);
});

test('the CLI rejects unsupported music styles and lists the available values', () => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'unused.mp4', '--music', 'invalid'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('--music must be one of'));
  for (const style of musicStyles) assert.ok(result.stderr.includes(style));
});
