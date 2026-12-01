// Optional acceptance runner. Playwright is a testing tool, not an app dependency.
// Set PLAYWRIGHT_MODULE to a module name or file: URL, and optionally BROWSER_EXECUTABLE.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { Storage, atomicWrite } from '../server/storage.mjs';
import { createReviewServer, closeReviewServer } from '../server/api.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const temp = await mkdtemp(path.join(tmpdir(), 'implementation-review-browser-'));
const artifacts = path.resolve('.test-artifacts/screenshots'); await mkdir(artifacts, { recursive: true });
let failWrite = false;
const storage = await new Storage(temp, { writeJson: (file, value) => atomicWrite(file, value, { beforeRename: () => { if (failWrite) throw new Error('Simulated write failure'); } }) }).init();
const server = createReviewServer({ storage, logger: { error() {} } });
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const report = JSON.parse(await readFile(new URL('../examples/report.json', import.meta.url)));
report.requirements[0].implementation.references[0].snippet = '<script>window.__xss = true</script>\nline2\nline3\nline4\nline5';
async function publish(value) {
  const res = await fetch(`${base}/api/sessions/${value.sessionId}/report`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  assert.ok(res.ok, `publish ${res.status}`);
}
const browsers = []; const errors = [];
let protectedServer;
try {
  await publish(report);
  const options = { headless: true, ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) };
  const browserA = await chromium.launch(options); browsers.push(browserA);
  const browserB = await chromium.launch(options); browsers.push(browserB);
  const contextA = await browserA.newContext({ viewport: { width: 1440, height: 1050 } });
  const contextB = await browserB.newContext({ viewport: { width: 1440, height: 1050 } });
  const a = await contextA.newPage(), b = await contextB.newPage();
  for (const page of [a, b]) { page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(15000); }
  const newForm = page => page.locator('#new-comment-slot form');
  const reviewForm = page => page.locator('#review-box form');
  const waitComment = (page, text) => page.locator('.comment-text').filter({ hasText: text }).waitFor();
  await Promise.all([a.goto(`${base}/?session=${report.sessionId}`), b.goto(`${base}/?session=${report.sessionId}`)]);
  await a.getByRole('heading', { name: 'Поиск по всем страницам', exact: true }).waitFor();
  assert.match(await a.locator('.diff-cell.after pre code').first().innerText(), /<script>/);
  assert.equal(await a.locator('.diff-cell.after .line-number').first().innerText(), '42');
  assert.equal(await a.locator('.diff-file').count(), 1);
  assert.ok(await a.locator('.diff-highlight').count() > 0);
  assert.equal(await a.locator('.diff-cell script').count(), 0);
  assert.equal(await a.evaluate(() => window.__xss), undefined);
  const context = a.locator('.requirement-context');
  await context.getByRole('heading', { name: 'Контекст', exact: true }).waitFor();
  assert.match(await context.innerText(), /extractText уже существовала/);
  assert.match(await context.innerText(), /Существующий код/);
  assert.doesNotMatch(await context.innerText(), /Новая версия|Старая версия|Без сравнения/);
  assert.deepEqual(await context.locator('.line-number').allTextContents(), ['8', '9', '10']);
  assert.equal(await context.locator('.diff-stats,.added,.deleted,.before,.after').count(), 0);
  await a.screenshot({ path: path.join(artifacts, 'initial-report.png'), fullPage: true });
  await a.getByRole('button', { name: /R-002/ }).click();
  await a.getByRole('heading', { name: 'Отмена устаревшего поиска', exact: true }).waitFor();
  assert.match(await a.locator('#requirement-body').innerText(), /Не реализовано/);
  assert.equal(await a.locator('.requirement-context').count(), 0);
  await a.getByRole('button', { name: /R-001/ }).click();
  await a.getByLabel('Новое замечание').fill('<img src=x onerror="window.__xss=true"> Browser A');
  await newForm(a).getByRole('button', { name: 'Добавить замечание' }).click();
  await waitComment(a, 'Browser A'); await waitComment(b, 'Browser A');
  await a.waitForFunction(() => document.querySelector('#new-comment-slot textarea').value === '');
  assert.equal(await b.locator('.comment-text img').count(), 0);
  assert.equal(await b.evaluate(() => window.__xss), undefined);
  console.log('PASS AC-04/05/08/15: requirement view, code, comment save, two independent browser processes polling, inert HTML.');

  await a.getByLabel('Статус проверки').selectOption('accepted');
  await reviewForm(a).getByRole('button', { name: 'Сохранить', exact: true }).click();
  await b.waitForFunction(() => document.querySelector('#review-box select').value === 'accepted');
  await b.reload(); await waitComment(b, 'Browser A');
  await b.waitForFunction(() => document.querySelector('#review-box select').value === 'accepted');
  console.log('PASS AC-06 (browser reload): saved comment and review restore. Process restart is tested separately.');

  await b.getByLabel('Новое замечание').fill('Несохранённый черновик B');
  await b.getByLabel('Новое замечание').evaluate(node => { node.focus(); node.setSelectionRange(4, 4); });
  const scrollBefore = await b.evaluate(() => scrollY);
  await a.getByLabel('Новое замечание').fill('Вторая запись A');
  await newForm(a).getByRole('button', { name: 'Добавить замечание' }).click();
  await waitComment(b, 'Вторая запись A');
  assert.equal(await b.getByLabel('Новое замечание').inputValue(), 'Несохранённый черновик B');
  assert.equal(await b.getByLabel('Новое замечание').evaluate(node => document.activeElement === node && node.selectionStart === 4), true);
  assert.equal(await b.evaluate(() => scrollY), scrollBefore);
  assert.equal(await newForm(b).getByRole('button', { name: 'Добавить замечание' }).isDisabled(), true);
  await newForm(b).getByRole('button', { name: /Данные проверены/ }).click();
  await b.waitForFunction(() => !document.querySelector('#new-comment-slot button[type=submit]').disabled);
  assert.equal(await newForm(b).getByRole('button', { name: 'Добавить замечание' }).isEnabled(), true);
  const feedbackFile = path.join(storage.directory(report.sessionId), 'feedback.json'); const before = await readFile(feedbackFile);
  const next = structuredClone(report); next.revision = 2; next.requirements.shift();
  await publish(next);
  await b.getByText('Требование отсутствует в текущем отчёте.', { exact: false }).waitFor();
  assert.deepEqual(await readFile(feedbackFile), before);
  assert.match(await b.locator('#review-box').innerText(), /Предыдущая оценка: Принято, Rev 1/);
  assert.equal(await b.getByLabel('Новое замечание').inputValue(), 'Несохранённый черновик B');
  assert.equal(await newForm(b).getByRole('button', { name: 'Добавить замечание' }).isDisabled(), true);
  await a.getByText('Требование отсутствует в текущей ревизии.', { exact: false }).first().waitFor();
  await a.locator('.comment').first().getByRole('button', { name: 'Редактировать', exact: true }).click();
  await a.getByLabel('Редактирование замечания').fill('Правка к удалённому требованию');
  await a.locator('.comment form').getByRole('button', { name: 'Сохранить', exact: true }).click();
  await waitComment(b, 'Правка к удалённому требованию');
  await a.locator('.comment').filter({ hasText: 'Правка к удалённому требованию' }).getByRole('button', { name: 'Разрешить', exact: true }).click();
  await a.locator('.comment.resolved').filter({ hasText: 'Правка к удалённому требованию' }).waitFor();
  await a.locator('.comment.resolved').getByRole('button', { name: 'Открыть снова', exact: true }).click();
  await a.locator('.comment.open').filter({ hasText: 'Правка к удалённому требованию' }).waitFor();
  console.log('PASS AC-10/11/13/14: stale review, removed requirement, draft retained, immutable feedback publication, edit/resolve/reopen.');

  await a.getByRole('button', { name: /R-002/ }).click();
  // Even an untouched form from Rev 1 requires acknowledgement of Rev 2.
  assert.equal(await newForm(a).getByRole('button', { name: 'Добавить замечание' }).isDisabled(), true);
  await newForm(a).getByRole('button', { name: /Данные проверены/ }).click();
  await a.waitForFunction(() => !document.querySelector('#new-comment-slot button[type=submit]').disabled);
  await a.getByLabel('Новое замечание').fill('Черновик при ошибке диска'); failWrite = true;
  await newForm(a).getByRole('button', { name: 'Добавить замечание' }).click();
  await a.getByText('Результат запроса неизвестен.', { exact: false }).waitFor();
  assert.equal(await a.getByLabel('Новое замечание').inputValue(), 'Черновик при ошибке диска');
  assert.equal((await storage.readFeedback(report.sessionId)).comments.some(c => c.text === 'Черновик при ошибке диска'), false);
  failWrite = false;
  await newForm(a).getByRole('button', { name: /Данные проверены/ }).click();
  await newForm(a).getByRole('button', { name: 'Добавить замечание' }).click();
  await waitComment(a, 'Черновик при ошибке диска');
  await a.waitForFunction(() => document.querySelector('#new-comment-slot textarea').value === '');
  await a.getByLabel('Новое замечание').fill('Ответ потерян после записи');
  let interruptedPosts = 0;
  await a.route('**/comments', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    interruptedPosts++; await route.fetch(); await route.abort('failed');
  });
  await newForm(a).getByRole('button', { name: 'Добавить замечание' }).click();
  await a.getByText('Результат запроса неизвестен.', { exact: false }).waitFor();
  await waitComment(a, 'Ответ потерян после записи');
  assert.equal(interruptedPosts, 1);
  assert.equal(await a.getByLabel('Новое замечание').inputValue(), 'Ответ потерян после записи');
  assert.equal(await newForm(a).getByRole('button', { name: 'Добавить замечание' }).isDisabled(), true);
  assert.equal((await storage.readFeedback(report.sessionId)).comments.filter(c => c.text === 'Ответ потерян после записи').length, 1);
  await a.unroute('**/comments');
  console.log('PASS AC-18: write failure and response lost after durable POST preserve drafts and never retry automatically.');

  const second = { ...report, sessionId: 'second', title: 'Вторая независимая задача' };
  await publish(second);
  await a.waitForFunction(() => [...document.querySelector('#session-select').options].some(o => o.value === 'second'));
  let releaseDelayed, markDelayed;
  const gate = new Promise(resolve => { releaseDelayed = resolve; });
  const delayed = new Promise(resolve => { markDelayed = resolve; });
  let intercepted = false;
  const snapshotUrl = `${base}/api/sessions/${report.sessionId}`;
  await a.route(snapshotUrl, async route => {
    if (intercepted) return route.continue();
    intercepted = true; const response = await route.fetch(); markDelayed(); await gate; await route.fulfill({ response });
  });
  await delayed;
  await a.locator('#session-select').selectOption('second');
  releaseDelayed();
  await a.locator('#report-info h1').filter({ hasText: 'Вторая независимая задача' }).waitFor();
  assert.equal(await a.locator('.comment').count(), 0);
  await a.unroute(snapshotUrl);
  await a.locator('#session-select').selectOption(report.sessionId);
  await a.getByRole('heading', { name: 'Отмена устаревшего поиска', exact: true }).waitFor();
  assert.equal(await a.getByLabel('Новое замечание').inputValue(), 'Ответ потерян после записи');
  console.log('PASS delayed polling response is ignored after session change; session drafts remain isolated.');

  protectedServer = createReviewServer({ storage, token: 'browser-test-token-'.padEnd(40, 'x') });
  protectedServer.listen(0, '127.0.0.1'); await once(protectedServer, 'listening');
  const protectedPage = await contextB.newPage(); protectedPage.on('pageerror', error => errors.push(error.message));
  await protectedPage.goto(`http://127.0.0.1:${protectedServer.address().port}/?session=${report.sessionId}`);
  await protectedPage.getByLabel('Токен доступа к API', { exact: true }).fill('wrong');
  await protectedPage.getByRole('button', { name: 'Подключиться' }).click();
  await protectedPage.getByText('Введите токен доступа к API.', { exact: true }).waitFor();
  await protectedPage.getByLabel('Токен доступа к API', { exact: true }).fill('browser-test-token-'.padEnd(40, 'x'));
  await protectedPage.getByRole('button', { name: 'Подключиться' }).click();
  await protectedPage.getByRole('heading', { name: 'Отмена устаревшего поиска', exact: true }).waitFor();
  assert.equal(new URL(protectedPage.url()).searchParams.has('token'), false);
  console.log('PASS token entry, invalid token rejection, successful authenticated polling.');

  const diffReport = { ...structuredClone(report), sessionId: 'diff-regression', title: 'Проверка сравнения кода', requirements: [structuredClone(report.requirements[0])] };
  const reference = (file, side, snippet, startLine = 1) => ({ file, side, ...(snippet === undefined ? {} : { snippet, startLine, endLine: startLine + snippet.split('\n').length - 1 }) });
  diffReport.requirements[0].implementation.references = [
    reference('alignment.js', 'before', 'start\nremoved\nkeep\nend', 10),
    reference('alignment.js', 'after', 'start\nkeep\ninserted\nextra\nend', 40),
    reference('unknown.js', 'after', 'const available = true;'),
    reference('file-only.js', 'before'),
    reference('inline.js', 'before', 'const value = oldName;\n<script>window.__diffXss = true</script>'),
    reference('inline.js', 'after', 'const value = newName;\n<img src=x onerror="window.__diffXss=true">')
  ];
  diffReport.requirements[0].context = {
    summary: '<img src=x onerror="window.__contextXss=true"> Existing helpers used by the changed code.',
    references: [
      { file: 'alignment.js', symbol: 'existingHelper', startLine: 50, endLine: 51, snippet: '<script>window.__contextXss=true</script>\r\nreturn existingValue;\r\n' },
      { file: 'existing-config.json' }
    ]
  };
  await publish(diffReport);
  const diffPage = await contextA.newPage(); diffPage.on('pageerror', error => errors.push(error.message));
  await diffPage.goto(`${base}/?session=${diffReport.sessionId}`);
  await diffPage.locator('.diff-file').nth(3).waitFor();
  const aligned = diffPage.locator('.diff-file').first();
  assert.deepEqual(await aligned.locator('.diff-row:not(.diff-headings)').evaluateAll(rows => rows.map(row => [...row.children].map(cell => cell.querySelector('.line-number')?.textContent ?? null))), [
    ['10', '40'], ['11', null], ['12', '41'], [null, '42'], [null, '43'], ['13', '44']
  ]);
  assert.equal((await aligned.locator('.diff-stats').innerText()).replace(/\s/g, ''), '+2−1');
  assert.ok(await aligned.locator('.diff-row:not(.diff-headings)').evaluateAll(rows => rows.every(row => [...row.children].every(cell => cell.getBoundingClientRect().height === 24))));
  assert.match(await diffPage.locator('.diff-file').nth(1).innerText(), /Старая версия: фрагмент не предоставлен/);
  assert.equal(await diffPage.locator('.diff-file').nth(1).locator('.added,.deleted').count(), 0);
  assert.match(await diffPage.locator('.diff-file').nth(2).innerText(), /Фрагмент не предоставлен/);
  assert.deepEqual(await diffPage.locator('.diff-file').nth(3).locator('.diff-row').nth(1).locator('mark').allTextContents(), ['oldName', 'newName']);
  assert.equal(await diffPage.locator('.diff-cell img,.diff-cell script').count(), 0);
  assert.equal(await diffPage.evaluate(() => window.__diffXss), undefined);
  const diffContext = diffPage.locator('.requirement-context');
  assert.equal(await diffContext.locator('.context-file').count(), 2);
  assert.deepEqual(await diffContext.locator('.line-number').allTextContents(), ['50', '51']);
  assert.match(await diffContext.locator('.context-file').nth(1).innerText(), /Фрагмент не предоставлен/);
  assert.equal(await diffContext.locator('.diff-stats,.added,.deleted,.before,.after,img,script').count(), 0);
  assert.equal(await diffPage.evaluate(() => window.__contextXss), undefined);
  await diffContext.locator('summary').first().click(); assert.equal(await diffContext.locator('.diff-scroll').isVisible(), false);
  await diffContext.locator('summary').first().press('Enter'); assert.equal(await diffContext.locator('.diff-scroll').isVisible(), true);
  await aligned.locator('summary').click(); assert.equal(await aligned.locator('.diff-scroll').isVisible(), false);
  await aligned.locator('summary').press('Enter'); assert.equal(await aligned.locator('.diff-scroll').isVisible(), true);
  await diffPage.screenshot({ path: path.join(artifacts, 'diff-desktop.png'), fullPage: true });
  await diffPage.setViewportSize({ width: 390, height: 844 });
  assert.equal(await diffPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.ok(await diffPage.locator('.diff-scroll').evaluateAll(nodes => nodes.every(node => node.scrollWidth > node.clientWidth)));
  await diffPage.screenshot({ path: path.join(artifacts, 'diff-mobile.png'), fullPage: true });
  console.log('PASS split diff and separate unchanged context: alignment, source numbers, highlights, missing snippets, collapse, inert HTML and narrow scrolling.');

  await a.evaluate(() => window.scrollTo(0, 0));
  await a.screenshot({ path: path.join(artifacts, 'desktop.png'), fullPage: true });
  await a.setViewportSize({ width: 390, height: 844 });
  assert.equal(await a.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await a.screenshot({ path: path.join(artifacts, 'mobile.png'), fullPage: true });
  assert.deepEqual(errors, []);
  console.log(`PASS narrow layout and zero browser runtime errors. Screenshots: ${artifacts}`);
} catch (error) {
  for (let i = 0; i < browsers.length; i++) {
    const page = browsers[i].contexts()[0]?.pages()[0];
    await page?.screenshot({ path: path.join(artifacts, `failure-${i}.png`), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  for (const browser of browsers) await browser.close();
  if (protectedServer) await closeReviewServer(protectedServer, storage);
  await closeReviewServer(server, storage);
  await rm(temp, { recursive: true, force: true });
}
