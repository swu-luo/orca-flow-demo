const styles = `body{max-width:42rem;margin:12vh auto;padding:0 1.5rem;font:18px/1.65 system-ui,sans-serif;color:#172d3b}h1{font-size:2rem}a{color:#145984}.meta{color:#3c5a6b}.links{display:flex;gap:1.25rem}.warn{color:#8a4b12}`;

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
    if (pathname === '/') return new Response(homePage(env), { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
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

// The element only ever holds the validated short commit or the literal placeholder, so it needs no escaping.
function homePage(env) {
  const commit = readBuildSha(env);
  const revision = commit ? commit.slice(0, 7) : 'unknown';
  const notice = commit ? '' : '<p class="warn">提交号缺失或格式异常，可前往版本接口排查错误码。</p>';
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orca 开发流程测试站</title>
<style>${styles}</style>
<main><h1>Orca 开发流程测试站</h1><p>用于验证发布与回滚流程的演示站点。</p><p class="meta">当前提交：<code id="revision">${revision}</code></p>${notice}<nav class="links" aria-label="接口链接"><a href="/healthz">查看服务状态</a><a href="/version">查看完整版本信息</a></nav></main></html>`;
}
