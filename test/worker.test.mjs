import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.mjs';

const env = { BUILD_SHA: '1'.repeat(40), CF_VERSION_METADATA: { id: 'local-test-version' } };
const get = (path, method = 'GET') => worker.fetch(new Request(`https://demo.test${path}`, { method }), env);

const apiRequest = (path, bindings, method = 'GET') =>
  worker.fetch(new Request(`https://demo.test${path}`, { method }), bindings);

async function assertVersionError(bindings, error) {
  for (const path of ['/version', '/healthz']) {
    const response = apiRequest(path, bindings);
    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), path === '/healthz' ? { service: 'orca-flow-demo', error } : { error });
  }
}

test('/version returns only the full commit and the serving Worker version', async () => {
  const response = get('/version');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/json/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { commit: env.BUILD_SHA, workerVersion: env.CF_VERSION_METADATA.id });
});

test('valid Worker IDs are returned verbatim and the health response keeps its wire format', async () => {
  const commit = 'abcdef0123'.repeat(4);
  const workerVersion = '  local-test-version  ';
  const bindings = { BUILD_SHA: commit, CF_VERSION_METADATA: { id: workerVersion } };
  assert.deepEqual(await apiRequest('/version', bindings).json(), { commit, workerVersion });
  assert.equal(await apiRequest('/healthz', bindings).text(), JSON.stringify({ service: 'orca-flow-demo', commit, workerVersion }));
});

test('unsupported methods return 405 before reading any bindings', async () => {
  const unreadable = new Proxy({}, { get() { assert.fail('bindings accessed before the method check'); } });
  for (const method of ['POST', 'HEAD', 'PUT']) {
    for (const path of ['/version', '/healthz', '/', '/absent']) {
      const response = apiRequest(path, unreadable, method);
      assert.equal(response.status, 405);
      assert.equal(response.headers.get('allow'), 'GET');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(await response.text(), '');
    }
  }
});

test('only the exact /version pathname matches', async () => {
  for (const path of ['/version/', '/version/extra', '/versions']) {
    const response = apiRequest(path, {});
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(await response.text(), 'Not found');
  }
  assert.equal(get('/version?details=1').status, 200);
});

test('invalid build SHAs make both JSON endpoints unavailable', async () => {
  for (const sha of [undefined, '', 'a'.repeat(7), 'a'.repeat(41), 'Z'.repeat(40), 'A'.repeat(40), '<script>', [env.BUILD_SHA]]) {
    await assertVersionError({ ...env, BUILD_SHA: sha }, 'invalid_build_sha');
  }
});

test('missing, blank or non-string Worker IDs make both JSON endpoints unavailable', async () => {
  for (const metadata of [undefined, null, {}, { id: '' }, { id: '   ' }, { id: 1 }]) {
    await assertVersionError({ ...env, CF_VERSION_METADATA: metadata }, 'unavailable_worker_version');
  }
});

test('missing bindings report the build SHA error first', async () => {
  await assertVersionError({}, 'invalid_build_sha');
  await assertVersionError(undefined, 'invalid_build_sha');
});

test('the health response identifies the build and the serving Worker', async () => {
  const r = get('/healthz');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { service: 'orca-flow-demo', commit: env.BUILD_SHA, workerVersion: env.CF_VERSION_METADATA.id });
  assert.equal(r.headers.get('cache-control'), 'no-store');
});
test('serves an HTML home page', async () => {
  const r = get('/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(await r.text(), /Orca/);
});
test('reports unsupported routes and methods', () => {
  assert.equal(get('/absent').status, 404);
  assert.equal(get('/', 'POST').status, 405);
});

const homePage = (bindings = env) => apiRequest('/', bindings);
const revisionOf = html => {
  const match = html.match(/<code id="revision">([^<]*)<\/code>/);
  assert.ok(match, 'the home page must render one #revision element');
  return match[1];
};

test('the home page renders the seven-character short commit from the binding', async () => {
  assert.equal(revisionOf(await homePage().text()), env.BUILD_SHA.slice(0, 7));
  const other = 'abcdef0123'.repeat(4);
  assert.equal(revisionOf(await homePage({ ...env, BUILD_SHA: other }).text()), other.slice(0, 7));
});

test('the short commit is rendered without surrounding whitespace', async () => {
  const rendered = revisionOf(await homePage().text());
  assert.equal(rendered, rendered.trim());
});

test('the home page keeps the health link and offers the version endpoint', async () => {
  const html = await homePage().text();
  assert.match(html, /<a href="\/healthz">查看服务状态<\/a>/);
  assert.match(html, /<a href="\/version">查看完整版本信息<\/a>/);
  assert.match(html, /<nav class="links" aria-label="接口链接">/);
});

test('an invalid build SHA degrades the home page instead of failing it', async () => {
  for (const sha of [undefined, '', 'a'.repeat(7), 'a'.repeat(41), 'Z'.repeat(40), '<script>']) {
    const response = homePage({ ...env, BUILD_SHA: sha });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const html = await response.text();
    assert.equal(revisionOf(html), 'unknown');
    assert.match(html, /提交号缺失或格式异常/);
    assert.doesNotMatch(html, /<script>/);
  }
});

test('an unavailable Worker version leaves the home page revision intact', async () => {
  for (const metadata of [undefined, null, {}, { id: '' }, { id: '   ' }]) {
    const html = await homePage({ ...env, CF_VERSION_METADATA: metadata }).text();
    assert.equal(revisionOf(html), env.BUILD_SHA.slice(0, 7));
    assert.doesNotMatch(html, /提交号缺失或格式异常/);
  }
});

test('missing bindings still serve the home page with the placeholder', async () => {
  for (const bindings of [{}, undefined]) {
    const response = apiRequest('/', bindings);
    assert.equal(response.status, 200);
    assert.equal(revisionOf(await response.text()), 'unknown');
  }
});
