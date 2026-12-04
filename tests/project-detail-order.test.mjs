import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const appUrl = 'http://127.0.0.1:4173';
const driverUrl = 'http://127.0.0.1:4444';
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
    const onOutput = (chunk) => {
      output += chunk.toString();
      if (ready.test(output)) {
        clearTimeout(timer);
        resolve(child);
      }
    };
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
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

async function screenshot(name) {
  if (!process.env.PROJECT_ORDER_SCREENSHOTS) return;
  const png = await request('GET', `/session/${sessionId}/screenshot`);
  await writeFile(join(process.env.PROJECT_ORDER_SCREENSHOTS, `${name}.png`), Buffer.from(png, 'base64'));
}

async function openProject(project) {
  await request('POST', `/session/${sessionId}/url`, { url: `${appUrl}/projects/${project}` });
  const result = await request('POST', `/session/${sessionId}/execute/async`, {
    script: `
      const done = arguments[arguments.length - 1];
      const requiresStills = arguments[0];
      const ready = () => document.querySelector('main h1') &&
        (!requiresStills || document.querySelector('main img[alt^="Still "]'));
      if (ready()) return done(true);
      const observer = new MutationObserver(() => {
        if (ready()) { observer.disconnect(); done(true); }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(() => { observer.disconnect(); done(false); }, 15000);
    `,
    args: [project === 'dale' || project === 'la-misma-sombra'],
  });
  assert.equal(result, true, `project ${project} did not render the expected content`);
}

before(async () => {
  app = await start('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', '4173', '--strictPort'], /ready in/);
  driver = await start('geckodriver', ['--host', '127.0.0.1', '--port', '4444'], /Listening on/);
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

test('DALE renders stills before video, title and credits', async () => {
  await openProject('dale');
  const state = await execute(`
    const main = document.querySelector('main');
    const still = main.querySelector('img[alt^="Still "]');
    const video = main.querySelector('iframe');
    const title = main.querySelector('h1');
    const credits = [...main.querySelectorAll('h3')].find(x => /créditos|credits/i.test(x.textContent));
    const follows = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
    return { still: !!still, video: !!video, title: title?.textContent.trim(), credits: !!credits,
      stillBeforeVideo: follows(still, video), videoBeforeTitle: follows(video, title),
      titleBeforeCredits: follows(title, credits) };
  `);
  assert.equal(state.still, true, 'DALE stills must actually render');
  assert.equal(state.video, true, 'DALE video must actually render');
  assert.equal(state.title, 'DALE!!');
  assert.equal(state.credits, true, 'DALE credits must actually render');
  assert.equal(state.stillBeforeVideo, true, `stills must precede video in the rendered DOM: ${JSON.stringify(state)}`);
  assert.equal(state.videoBeforeTitle, true);
  assert.equal(state.titleBeforeCredits, true);
});

test('La Misma Sombra renders its requested video after stills', async () => {
  await openProject('la-misma-sombra');
  const state = await execute(`
    const main = document.querySelector('main');
    const still = main.querySelector('img[alt^="Still "]');
    const video = main.querySelector('iframe');
    return { still: !!still, title: main.querySelector('h1')?.textContent.trim(),
      video: !!video, src: video?.getAttribute('src'),
      stillBeforeVideo: !!(still && video && (still.compareDocumentPosition(video) & Node.DOCUMENT_POSITION_FOLLOWING)) };
  `);
  assert.equal(state.still, true, 'La Misma Sombra stills must actually render');
  assert.equal(state.title, 'La Misma Sombra');
  assert.equal(state.video, true, `La Misma Sombra iframe is absent: ${JSON.stringify(state)}`);
  assert.equal(state.src, 'https://www.youtube.com/embed/ko2g2S2ceS0');
  assert.equal(state.stillBeforeVideo, true);
});

for (const viewport of [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
]) {
  for (const language of [
    { code: 'ES', description: 'cortometraje visceral' },
    { code: 'EN', description: 'visceral short film' },
  ]) {
    test(`DALE ${viewport.name} ${language.code}: visual order and viewer`, async () => {
      await request('POST', `/session/${sessionId}/window/rect`, { width: viewport.width, height: viewport.height });
      await openProject('dale');
      await click('xpath', `//header//button[normalize-space(.)='${language.code}']`);
      const translated = await request('POST', `/session/${sessionId}/execute/async`, {
        script: `
          const expected = arguments[0], done = arguments[arguments.length - 1];
          const ready = () => document.querySelector('main h1')?.parentElement.querySelector('p')?.textContent.includes(expected);
          if (ready()) return done(true);
          const observer = new MutationObserver(() => {
            if (ready()) { observer.disconnect(); done(true); }
          });
          observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
          setTimeout(() => { observer.disconnect(); done(false); }, 5000);
        `,
        args: [language.description],
      });
      assert.equal(translated, true, `${language.code} description did not render`);
      const layout = await execute(`
        const main = document.querySelector('main');
        const image = main.querySelector('img[alt^="Still "]');
        const gallery = image.closest('section');
        const video = main.querySelector('iframe');
        const title = main.querySelector('h1');
        const description = title.parentElement.querySelector('p');
        const credits = [...main.querySelectorAll('h3')].find(x => /créditos|credits/i.test(x.textContent));
        const rect = x => { const r = x.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
        return { viewport: { width: innerWidth, height: innerHeight },
          gallery: rect(gallery), video: rect(video), title: rect(title),
          description: rect(description), credits: rect(credits),
          stillCount: gallery.querySelectorAll('img[alt^="Still "]').length,
          galleryHeading: !!gallery.querySelector('h1,h2,h3,h4,h5,h6'),
          galleryColumns: getComputedStyle(gallery.querySelector('.grid')).gridTemplateColumns };
      `);
      assert.ok(viewport.name === 'mobile' ? layout.viewport.width < 600 : layout.viewport.width >= 1024,
        `unexpected actual viewport: ${JSON.stringify(layout.viewport)}`);
      assert.ok(layout.stillCount > 0);
      assert.equal(layout.galleryHeading, false);
      for (const name of ['gallery', 'video', 'title', 'description', 'credits']) {
        assert.ok(layout[name].width > 0 && layout[name].height > 0, `${name} not visible: ${JSON.stringify(layout)}`);
      }
      assert.ok(layout.gallery.bottom <= layout.video.top, `gallery/video visual order: ${JSON.stringify(layout)}`);
      assert.ok(layout.video.bottom <= layout.title.top, `video/title visual order: ${JSON.stringify(layout)}`);
      assert.ok(layout.title.bottom <= layout.description.top, `title/description visual order: ${JSON.stringify(layout)}`);
      assert.ok(layout.description.bottom <= layout.credits.top, `description/credits visual order: ${JSON.stringify(layout)}`);
      console.log(`DALE ${viewport.name} ${language.code} ${JSON.stringify(layout)}`);

      const captureName = `dale-${viewport.name}-${language.code.toLowerCase()}`;
      await screenshot(`${captureName}-gallery`);
      await click('css selector', 'main img[alt^="Still "]');
      const opened = await execute(`return !!document.querySelector('[role="dialog"] img');`);
      assert.equal(opened, true, 'clicking a still must open the viewer');
      await screenshot(`${captureName}-viewer`);
      await click('css selector', `[role="dialog"] button[aria-label="${language.code === 'ES' ? 'Cerrar visor de imágenes' : 'Close image viewer'}"]`);
      const closed = await execute(`return !document.querySelector('[role="dialog"] img');`);
      assert.equal(closed, true, 'close button must close the viewer');
      await execute(`
        const title = document.querySelector('main h1');
        const header = document.querySelector('header').getBoundingClientRect();
        window.scrollTo(0, title.getBoundingClientRect().top + scrollY - header.height - 20);
      `);
      await screenshot(`${captureName}-info`);
    });
  }
}

test('La Misma Sombra visual order and exact iframe URL', async () => {
  await request('POST', `/session/${sessionId}/window/rect`, { width: 1440, height: 900 });
  await openProject('la-misma-sombra');
  const layout = await execute(`
    const main = document.querySelector('main');
    const image = main.querySelector('img[alt^="Still "]');
    const gallery = image.closest('section');
    const video = main.querySelector('iframe');
    const title = main.querySelector('h1');
    const credits = [...main.querySelectorAll('h3')].find(x => /créditos|credits/i.test(x.textContent));
    return { src: video.getAttribute('src'), galleryBottom: gallery.getBoundingClientRect().bottom,
      videoTop: video.getBoundingClientRect().top, videoBottom: video.getBoundingClientRect().bottom,
      titleTop: title.getBoundingClientRect().top, creditsTop: credits.getBoundingClientRect().top };
  `);
  assert.equal(layout.src, 'https://www.youtube.com/embed/ko2g2S2ceS0');
  assert.ok(layout.galleryBottom <= layout.videoTop && layout.videoBottom <= layout.titleTop &&
    layout.titleTop < layout.creditsTop, JSON.stringify(layout));
  console.log(`La Misma Sombra ${JSON.stringify(layout)}`);
});

test('Quimera keeps its title without stills or an empty description', async () => {
  await openProject('quimera');
  const state = await execute(`
    const main = document.querySelector('main'), title = main.querySelector('h1');
    return { title: title.textContent.trim(), stills: main.querySelectorAll('img[alt^="Still "]').length,
      description: !!title.parentElement.querySelector('p'), titleMargin: getComputedStyle(title).marginBottom,
      video: !!main.querySelector('iframe') };
  `);
  assert.deepEqual(state, { title: 'Quimera', stills: 0, description: false, titleMargin: '0px', video: true });
});

test('unknown project keeps fallback content without video or credits', async () => {
  await openProject('no-existe');
  const state = await execute(`
    const main = document.querySelector('main'), title = main.querySelector('h1');
    return { title: title.textContent.trim(), description: title.parentElement.querySelector('p')?.textContent.trim(),
      video: !!main.querySelector('iframe'), stills: main.querySelectorAll('img[alt^="Still "]').length,
      credits: !![...main.querySelectorAll('h3')].find(x => /créditos|credits/i.test(x.textContent)) };
  `);
  assert.deepEqual(state, { title: 'no existe', description: 'Descripción no disponible.', video: false, stills: 0, credits: false });
});
