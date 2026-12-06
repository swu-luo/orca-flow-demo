import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const [url, commit, workerVersion, mode] = process.argv.slice(2);
assert.match(commit, /^[0-9a-f]{40}$/);
assert.ok(workerVersion);
assert.ok(['baseline', 'feature'].includes(mode));
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
try {
  const page = await browser.newPage();
  const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
  assert.equal(response.status(), 200);
  assert.equal(new URL(page.url()).origin, new URL(url).origin);
  assert.ok(await page.locator('h1').isVisible());
  const fetchJson = async path => {
    const response = await page.request.get(new URL(path, url).href, { maxRedirects: 0 });
    assert.equal(response.status(), 200);
    const data = await response.json();
    assert.equal(data.commit, commit);
    assert.equal(data.workerVersion, workerVersion);
    return data;
  };
  assert.equal((await fetchJson('/healthz')).service, 'orca-flow-demo');
  if (mode === 'feature') {
    await fetchJson('/version');
    const revision = page.locator('#revision');
    await revision.waitFor({ state: 'visible' });
    await page.waitForFunction(sha => document.querySelector('#revision')?.textContent.trim() === sha, commit.slice(0, 7));
    assert.equal((await revision.innerText()).trim(), commit.slice(0, 7));
  } else {
    await page.getByRole('link', { name: '查看服务状态' }).click();
    assert.equal(new URL(page.url()).pathname, '/healthz');
  }
  console.log(JSON.stringify({ url, commit, workerVersion, mode }));
} finally { await browser.close(); }
