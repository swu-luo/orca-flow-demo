import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.mjs';

const env = { BUILD_SHA: '1'.repeat(40), CF_VERSION_METADATA: { id: 'local-test-version' } };
const get = (path, method = 'GET') => worker.fetch(new Request(`https://demo.test${path}`, { method }), env);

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
