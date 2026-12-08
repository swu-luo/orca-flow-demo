const page = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orca 开发流程测试站</title>
<style>body{max-width:42rem;margin:12vh auto;padding:0 1.5rem;font:18px/1.65 system-ui,sans-serif;color:#172d3b}h1{font-size:2rem}a{color:#145984}</style>
<main><h1>Orca 开发流程测试站</h1><p>初始版本已就绪。</p><a href="/healthz">查看服务状态</a></main></html>`;

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    const headers = { 'cache-control': 'no-store' };
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { ...headers, allow: 'GET' } });
    if (pathname === '/version' || pathname === '/healthz') {
      const version = versionInfo(env);
      const body = pathname === '/healthz' ? { service: 'orca-flow-demo', ...version } : version;
      return Response.json(body, { status: version.error ? 503 : 200, headers });
    }
    if (pathname === '/') return new Response(page, { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
    return new Response('Not found', { status: 404, headers });
  }
};

function readBuildSha(env) {
  const sha = env?.BUILD_SHA;
  return typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

function versionInfo(env) {
  const commit = readBuildSha(env);
  if (!commit) return { error: 'invalid_build_sha' };
  const workerVersion = env.CF_VERSION_METADATA?.id;
  if (typeof workerVersion !== 'string' || !workerVersion.trim()) return { error: 'unavailable_worker_version' };
  return { commit, workerVersion };
}
