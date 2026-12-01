import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import test from 'node:test';
import { parse } from '@babel/parser';
import generate from '@babel/generator';

const source = readFileSync('src/components/HomeArtwork.jsx', 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
const component = ast.program.body.find(node => node.declaration?.id?.name === 'HomeArtwork').declaration;
const runtime = structuredClone(component);
runtime.body.body.find(node => node.type === 'ReturnStatement').argument = { type: 'NullLiteral' };
const script = new Script(generate(runtime).code);
const primary = '/beforesending/assets/home-stage/before-sending-home-hd-v2.mp4';
const fallback = '/beforesending/assets/home-stage/before-sending-home.mp4';

function events(target = {}) {
  const listeners = new Map();
  return Object.assign(target, {
    listeners,
    addEventListener(name, handler) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(handler);
    },
    removeEventListener(name, handler) { listeners.get(name)?.delete(handler); },
    fire(name) { for (const handler of listeners.get(name) || []) handler(); },
    listenerCount() { return [...listeners.values()].reduce((count, handlers) => count + handlers.size, 0); },
  });
}

function run({ active = true, titlesReady = true, source = primary, support = true, readyState = 0, mediaError = null, failures = [] } = {}) {
  const document = events({ hidden: false });
  const video = events({
    readyState, error: mediaError, paused: true, playCount: 0, pauseCount: 0,
    canPlayType: () => support ? 'probably' : '',
    play() {
      this.playCount++;
      const failure = failures.shift();
      if (failure) return Promise.reject(Object.assign(new Error(failure), { name: failure }));
      this.paused = false;
      return Promise.resolve();
    },
    pause() { this.pauseCount++; this.paused = true; },
  });
  const updates = [], effects = [], timers = new Map();
  let ref = 0, state = 0, timer = 0;
  const context = {
    homeVideo: primary, homeFallbackVideo: fallback, homeTitles: [], document,
    window: {
      setTimeout(handler, delay) { timers.set(++timer, { handler, delay }); return timer; },
      clearTimeout(id) { timers.delete(id); },
    },
    useI18n: () => ({ language: 'zh' }), useMailboxEntry: () => () => {}, useHomeMotion: () => {},
    useRef: () => ({ current: ref++ === 0 ? null : video }),
    useState() {
      const index = state++;
      return [[false, titlesReady, source][index], value => updates.push({ index, value })];
    },
    useEffect(effect, dependencies) { effects.push({ effect, dependencies }); },
  };
  script.runInNewContext(context);
  context.HomeArtwork({ enter() {}, active });
  const playback = effects.find(effect => effect.dependencies.length === 3);
  const cleanup = playback.effect();
  return { video, document, updates, timers, cleanup, dependencies: playback.dependencies };
}

test('starts decoding before loadeddata, without waiting for entryReady', async () => {
  const result = run({ readyState: 1 });
  assert.equal(result.video.playCount, 1);
  assert.equal(result.video.muted, true);
  assert.equal(result.video.defaultMuted, true);
  assert.equal(result.video.playsInline, true);
  await Promise.resolve();
  assert.deepEqual(result.updates, []);
  result.video.readyState = 2;
  result.video.fire('loadeddata');
  assert.ok(result.updates.some(update => update.index === 0 && update.value === true));
  assert.equal(result.timers.size, 0);
  result.cleanup();
});

test('cached first frame can release the synchronized entrance', () => {
  const result = run({ readyState: 4 });
  assert.ok(result.updates.some(update => update.index === 0 && update.value === true));
  result.cleanup();
});

test('cached HEVC decode failure switches only to the existing H264 file', () => {
  const result = run({ support: false, mediaError: { code: 4 } });
  assert.equal(result.video.playCount, 0);
  assert.deepEqual(result.updates, [{ index: 0, value: false }, { index: 2, value: fallback }]);
});

test('a negative codec capability query cannot downgrade a working HD decoder', () => {
  const result = run({ support: false, readyState: 4 });
  assert.equal(result.video.playCount, 1);
  assert.ok(!result.updates.some(update => update.index === 2));
  result.cleanup();
});

test('decoder error falls back despite an optimistic canPlayType result', async () => {
  const result = run({ failures: ['NotSupportedError'] });
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(result.updates.some(update => update.index === 2 && update.value === fallback));
  result.cleanup();
});

test('media error uses fallback without remounting the video', () => {
  const result = run();
  result.video.fire('error');
  assert.ok(result.updates.some(update => update.index === 2 && update.value === fallback));
  result.cleanup();
});

test('fallback does not cycle back to HEVC or retry failed sources indefinitely', () => {
  const result = run({ source: fallback, support: false });
  assert.equal(result.video.playCount, 1);
  result.video.fire('error');
  for (const { handler } of result.timers.values()) handler();
  assert.equal(result.updates.length, 0);
  result.cleanup();
});

test('blocked autoplay retries on user interaction instead of staying paused', async () => {
  const result = run({ failures: ['NotAllowedError'] });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(result.updates.length, 0);
  result.video.readyState = 2;
  result.document.fire('pointerdown');
  assert.equal(result.video.playCount, 2);
  await Promise.resolve();
  assert.ok(result.updates.some(update => update.index === 0 && update.value === true));
  result.cleanup();
});

test('stalled initial load has a bounded fallback', () => {
  const result = run();
  const timer = [...result.timers.values()][0];
  assert.equal(timer.delay, 12000);
  timer.handler();
  assert.ok(result.updates.some(update => update.index === 2 && update.value === fallback));
  result.cleanup();
});

test('inactive home or unprepared titles cannot start playback', () => {
  for (const options of [{ active: false }, { titlesReady: false }]) {
    const result = run(options);
    assert.equal(result.video.playCount, 0);
    assert.equal(result.video.pauseCount, 1);
    assert.equal(result.video.listenerCount(), 0);
    assert.equal(result.document.listenerCount(), 0);
  }
});

test('visibility resumes the same source and cleanup removes all listeners', async () => {
  const result = run();
  result.document.hidden = true;
  result.document.fire('visibilitychange');
  assert.equal(result.video.paused, true);
  result.document.hidden = false;
  result.document.fire('visibilitychange');
  assert.equal(result.video.playCount, 2);
  result.cleanup();
  assert.equal(result.video.listenerCount(), 0);
  assert.equal(result.document.listenerCount(), 0);
  assert.equal(result.timers.size, 0);
  result.video.readyState = 4;
  await Promise.resolve();
  assert.deepEqual(result.updates, []);
});
