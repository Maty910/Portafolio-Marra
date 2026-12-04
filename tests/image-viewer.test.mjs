import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, test } from 'node:test';

const appUrl = 'http://127.0.0.1:4174';
const driverUrl = 'http://127.0.0.1:4445';
let app;
let driver;
let sessionId;

function start(command, args, ready) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} did not start: ${output}`));
    }, 20000);
    const read = (chunk) => {
      output += chunk.toString();
      if (ready.test(output)) {
        clearTimeout(timer);
        resolve(child);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`${command} exited (${code ?? signal}): ${output}`));
    });
  });
}

async function request(method, path, body) {
  const response = await fetch(`${driverUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  if (!response.ok || result.value?.error) {
    throw new Error(`WebDriver ${method} ${path}: ${JSON.stringify(result.value)}`);
  }
  return result.value;
}

async function execute(script, args = []) {
  return request('POST', `/session/${sessionId}/execute/sync`, { script, args });
}

async function click(using, value) {
  const element = await request('POST', `/session/${sessionId}/element`, { using, value });
  await request('POST', `/session/${sessionId}/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`, {});
}

async function keys(...values) {
  await request('POST', `/session/${sessionId}/actions`, {
    actions: [{
      type: 'key',
      id: 'keyboard',
      actions: values.flatMap(value => [{ type: 'keyDown', value }, { type: 'keyUp', value }]),
    }],
  });
}

async function viewerState(selector) {
  return execute(`
    const images = [...document.querySelectorAll(arguments[0])].map(image => image.getAttribute('src'));
    const dialog = document.querySelector('[role="dialog"]');
    return {
      images,
      src: dialog?.querySelector('img')?.getAttribute('src'),
      previousDisabled: dialog?.querySelector('[aria-label="Imagen anterior"]')?.disabled,
      nextDisabled: dialog?.querySelector('[aria-label="Siguiente imagen"]')?.disabled,
      openerFocused: document.activeElement === document.querySelectorAll(arguments[0])[Math.floor(images.length / 2)]?.closest('[role="button"]')
    };
  `, [selector]);
}

async function open(path, imageSelector) {
  await request('POST', `/session/${sessionId}/url`, { url: `${appUrl}${path}` });
  const ready = await request('POST', `/session/${sessionId}/execute/async`, {
    script: `
      const selector = arguments[0], done = arguments[arguments.length - 1];
      const ready = () => document.querySelectorAll(selector).length >= 3;
      if (ready()) return done(true);
      const observer = new MutationObserver(() => {
        if (ready()) { observer.disconnect(); done(true); }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(() => { observer.disconnect(); done(false); }, 15000);
    `,
    args: [imageSelector],
  });
  assert.equal(ready, true, `${path} did not render at least three thumbnails`);
  await click('xpath', "//header//button[normalize-space(.)='ES']");
  const expected = await execute(`const images = document.querySelectorAll(arguments[0]); return images[Math.floor(images.length / 2)].getAttribute('src');`, [imageSelector]);
  const elements = await request('POST', `/session/${sessionId}/elements`, { using: 'css selector', value: imageSelector });
  const element = elements[Math.floor(elements.length / 2)];
  await request('POST', `/session/${sessionId}/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`, {});
  return expected;
}

before(async () => {
  app = await start('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', '4174', '--strictPort'], /ready in/);
  driver = await start('geckodriver', ['--host', '127.0.0.1', '--port', '4445'], /Listening on/);
  const session = await request('POST', '/session', {
    capabilities: {
      alwaysMatch: {
        browserName: 'firefox',
        pageLoadStrategy: 'eager',
        'moz:firefoxOptions': { args: ['-headless'] },
      },
    },
  });
  sessionId = session.sessionId;
});

after(async () => {
  try {
    if (sessionId) await request('DELETE', `/session/${sessionId}`);
  } finally {
    driver?.kill();
    app?.kill();
  }
});

for (const [path, selector] of [
  ['/projects/dale', 'main img[alt^="Still "]'],
  ['/images', 'main img[alt^="Fotografía "]'],
]) {
  test(`${path}: middle thumbnail opens a viewer with an accessible next button`, async () => {
    const expected = await open(path, selector);
    const state = await execute(`
      const displayed = document.querySelector('img[alt="Vista completa"]');
      const buttons = [...document.querySelectorAll('button[aria-label]')];
      return { opened: !!displayed, src: displayed?.getAttribute('src'),
        next: buttons.some(button => button.getAttribute('aria-label') === 'Siguiente imagen') };
    `);
    assert.equal(state.opened, true, `${path} viewer did not open`);
    assert.equal(state.src, expected, `${path} did not open the selected thumbnail`);
    assert.equal(state.next, true, `${path} has no accessible next button: ${JSON.stringify(state)}`);
  });

  test(`${path}: catalog order, pointer and keyboard navigation, limits and focus`, async () => {
    const original = await open(path, selector);
    const initial = await viewerState(selector);
    const middle = Math.floor(initial.images.length / 2);
    assert.equal(original, initial.images[middle]);
    await click('css selector', '[role="dialog"] [aria-label="Siguiente imagen"]');
    assert.equal((await viewerState(selector)).src, initial.images[middle + 1]);
    await keys('\uE012');
    assert.equal((await viewerState(selector)).src, initial.images[middle]);
    await keys('\uE014', '\uE014');
    assert.equal((await viewerState(selector)).src, initial.images[middle + 2]);
    await keys(...Array(initial.images.length).fill('\uE012'));
    const first = await viewerState(selector);
    assert.equal(first.src, initial.images[0]);
    assert.equal(first.previousDisabled, true);
    await keys('\uE012');
    assert.equal((await viewerState(selector)).src, initial.images[0]);
    await keys(...Array(initial.images.length).fill('\uE014'));
    const last = await viewerState(selector);
    assert.equal(last.src, initial.images.at(-1));
    assert.equal(last.nextDisabled, true);
    await keys('\uE014');
    assert.equal((await viewerState(selector)).src, initial.images.at(-1));
    assert.deepEqual(last.images, initial.images);
    await keys('\uE00c');
    assert.equal(await execute(`return !!document.querySelector('[role="dialog"]')`), false);
    assert.equal((await viewerState(selector)).openerFocused, true);
    console.log(`${path}: catalog=${initial.images.length}, middle=${middle}, limits and focus verified`);
  });

  test(`${path}: Enter and Space open, controls close without closing on image`, async () => {
    await open(path, selector);
    await click('css selector', '[role="dialog"] [aria-label="Cerrar visor de imágenes"]');
    for (const key of ['\uE007', '\uE00d']) {
      await keys(key);
      assert.equal(await execute(`return !!document.querySelector('[role="dialog"] img')`), true);
      await click('css selector', '[role="dialog"] img');
      assert.equal(await execute(`return !!document.querySelector('[role="dialog"] img')`), true);
      await click('css selector', '[role="dialog"] [aria-label="Cerrar visor de imágenes"]');
      assert.equal((await viewerState(selector)).openerFocused, true);
    }
    await keys('\uE007');
    await request('POST', `/session/${sessionId}/actions`, {
      actions: [{ type: 'pointer', id: 'pointer', parameters: { pointerType: 'mouse' }, actions: [
        { type: 'pointerMove', origin: 'viewport', x: 5, y: 5 },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerUp', button: 0 },
      ] }],
    });
    assert.equal(await execute(`return !!document.querySelector('[role="dialog"]')`), false);
    assert.equal((await viewerState(selector)).openerFocused, true);
  });
}

test('viewer localizes labels and keyboard activation advances exactly once', async () => {
  await open('/images', 'main img[alt^="Fotografía "]');
  const original = await viewerState('main img[alt^="Fotografía "]');
  const middle = Math.floor(original.images.length / 2);
  await execute(`document.querySelector('[aria-label="Siguiente imagen"]').focus()`);
  await keys('\uE007');
  assert.equal((await viewerState('main img[alt^="Fotografía "]')).src, original.images[middle + 1]);
  await keys('\uE00d');
  assert.equal((await viewerState('main img[alt^="Fotografía "]')).src, original.images[middle + 2]);
  const immediate = await execute(`
    const image = document.querySelector('[role="dialog"] img');
    return { transform: getComputedStyle(image).transform, animations: image.getAnimations().length };
  `);
  assert.deepEqual(immediate, { transform: 'none', animations: 0 });
  await click('css selector', '[role="dialog"] [aria-label="Cerrar visor de imágenes"]');
  await click('xpath', "//header//button[normalize-space(.)='EN']");
  await click('css selector', 'main img[alt="Fotografía 6"]');
  const labels = await execute(`
    const dialog = document.querySelector('[role="dialog"]');
    return { dialog: dialog.getAttribute('aria-label'), image: dialog.querySelector('img').alt,
      buttons: [...dialog.querySelectorAll('button')].map(button => button.getAttribute('aria-label')) };
  `);
  assert.deepEqual(labels, { dialog: 'Image viewer', image: 'Full view',
    buttons: ['Close image viewer', 'Previous image', 'Next image'] });
});

test('pointer transition runs without a stale navigation queue', async () => {
  await open('/images', 'main img[alt^="Fotografía "]');
  const original = await viewerState('main img[alt^="Fotografía "]');
  const middle = Math.floor(original.images.length / 2);
  await execute(`
    window.__viewerTransitions = [];
    document.querySelector('[role="dialog"] img').addEventListener('transitionrun',
      event => window.__viewerTransitions.push(event.propertyName));
  `);
  await click('css selector', '[role="dialog"] [aria-label="Siguiente imagen"]');
  const ran = await request('POST', `/session/${sessionId}/execute/async`, {
    script: `
      const done = arguments[arguments.length - 1];
      const check = () => window.__viewerTransitions.length ? done(window.__viewerTransitions) : setTimeout(check, 20);
      check();
      setTimeout(() => done(window.__viewerTransitions), 1000);
    `,
    args: [],
  });
  assert.ok(ran.includes('transform') && ran.includes('opacity'), JSON.stringify(ran));
  await click('css selector', '[role="dialog"] [aria-label="Siguiente imagen"]');
  await click('css selector', '[role="dialog"] [aria-label="Siguiente imagen"]');
  assert.equal((await viewerState('main img[alt^="Fotografía "]')).src, original.images[middle + 3]);
  console.log(`pointer transitionrun: ${JSON.stringify(ran)}`);
});

test('isolated one-image fixture hides both arrows', async () => {
  await request('POST', `/session/${sessionId}/url`, { url: `${appUrl}/images` });
  const result = await request('POST', `/session/${sessionId}/execute/async`, {
    script: `
      const done = arguments[arguments.length - 1];
      (async () => {
        const viewerSource = await (await fetch('/src/ImageViewer.jsx')).text();
        const mainSource = await (await fetch('/src/main.jsx')).text();
        const reactPath = viewerSource.split('"').find(part => part.includes('/node_modules/.vite/deps/react.js?'));
        const domPath = mainSource.split('"').find(part => part.includes('/node_modules/.vite/deps/react-dom_client.js?'));
        if (!reactPath || !domPath) return done({ error: 'Vite optimized module URLs unavailable' });
        const [React, ReactDOM, context, viewer] = await Promise.all([
          import(reactPath), import(domPath), import('/src/LanguageContext.jsx'), import('/src/ImageViewer.jsx')
        ]);
        const fixture = document.createElement('div');
        const opener = document.createElement('button');
        opener.textContent = 'fixture opener';
        document.body.append(opener, fixture);
        const root = ReactDOM.default.createRoot(fixture);
        const image = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="1" height="1"%3E%3C/svg%3E';
        root.render(React.default.createElement(context.LanguageProvider, null,
          React.default.createElement(viewer.ImageViewer, { images: [image], initialIndex: 0, opener,
            onClose: () => root.render(null) })));
        const collect = () => {
          const dialog = fixture.querySelector('[role="dialog"]');
          if (!dialog) return setTimeout(collect, 20);
          done({ src: dialog.querySelector('img')?.getAttribute('src'),
            buttons: [...dialog.querySelectorAll('button')].map(button => button.getAttribute('aria-label')) });
        };
        collect();
        setTimeout(() => done({ error: 'fixture did not render' }), 5000);
      })().catch(error => done({ error: String(error) }));
    `,
    args: [],
  });
  assert.equal(result.error, undefined, JSON.stringify(result));
  assert.ok(result.src.startsWith('data:image/svg+xml,'));
  assert.deepEqual(result.buttons, ['Cerrar visor de imágenes']);
  console.log(`single-image fixture: ${JSON.stringify(result)}`);
});

test('reduced motion keeps pointer navigation immediate and stationary', async () => {
  await request('DELETE', `/session/${sessionId}`);
  sessionId = null;
  const session = await request('POST', '/session', {
    capabilities: { alwaysMatch: {
      browserName: 'firefox',
      pageLoadStrategy: 'eager',
      'moz:firefoxOptions': { args: ['-headless'], prefs: { 'ui.prefersReducedMotion': 1 } },
    } },
  });
  sessionId = session.sessionId;
  const matches = await execute(`return matchMedia('(prefers-reduced-motion: reduce)').matches`);
  assert.equal(matches, true, 'Firefox did not enable reduced-motion emulation');
  await open('/images', 'main img[alt^="Fotografía "]');
  const original = await viewerState('main img[alt^="Fotografía "]');
  await click('css selector', '[role="dialog"] [aria-label="Siguiente imagen"]');
  const state = await execute(`
    const image = document.querySelector('[role="dialog"] img');
    return { src: image.getAttribute('src'), transform: getComputedStyle(image).transform,
      duration: getComputedStyle(image).transitionDuration, animations: image.getAnimations().length };
  `);
  assert.equal(state.src, original.images[Math.floor(original.images.length / 2) + 1]);
  assert.equal(state.transform, 'none');
  assert.equal(state.duration, '0s');
  assert.equal(state.animations, 0);
  console.log(`reduced motion: ${JSON.stringify(state)}`);
});
