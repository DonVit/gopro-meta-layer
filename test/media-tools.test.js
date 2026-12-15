import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { inspectMedia } from '../src/media.js';

test('a missing FFprobe override identifies the selected executable', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gopro-media-'));
  const binary = path.join(directory, 'ffprobe.exe');
  try {
    await assert.rejects(inspectMedia('demo.mp4', AbortSignal.timeout(5000), binary), error => {
      assert.ok(error.message.includes('--ffprobe executable'));
      assert.ok(error.message.includes(binary));
      assert.ok(error.message.includes('ENOENT'));
      return true;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a permission-denied launch reports the executable and the OS error', { skip: process.platform === 'win32' }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gopro-media-'));
  const binary = path.join(directory, 'ffprobe test');
  try {
    await writeFile(binary, '#!/bin/sh\nexit 0\n', { mode: 0o600 });
    await assert.rejects(inspectMedia('demo.mp4', AbortSignal.timeout(5000), binary), error => {
      assert.ok(error.message.includes('Could not start ffprobe'));
      assert.ok(error.message.includes(binary));
      assert.match(error.message, /EACCES|EPERM/);
      return true;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
