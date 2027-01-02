// dist를 Cloudflare Pages에 두 번에 나눠 올린다.
// 한꺼번에 올리면, 새 첫 화면은 왔는데 그 화면이 쓰는 파일은 아직 없는 서버가 생겨 앱이 켜지지 않는다.
//   1. 지금 공개된 첫 화면은 그대로 두고 새 파일만 더한다
//   2. 새 파일이 도착한 것을 확인한 뒤 첫 화면을 바꾼다. 예전 첫 화면을 아직 보내는 서버를 위해 예전 파일도 한 번 더 남긴다
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const SITE = process.env.DEPLOY_SITE || 'https://readable-pdf.dokkev.com';
const WRANGLER = 'wrangler@4.177.0';
// 이 컴퓨터와 먼 지역의 서버는 직접 확인할 수 없으므로 조금 더 기다린다
const SETTLE_MS = Number(process.env.DEPLOY_SETTLE_MS ?? 60_000);
const PAGE = ['index.html', 'sw.js'];
const dist = fileURLToPath(new URL('../dist', import.meta.url));

async function get(name) {
  const path = name === 'index.html' ? '' : name;
  const res = await fetch(`${SITE}/${path}`, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// 서비스 워커가 미리 받는 파일의 목록
const filesIn = (sw) => [...String(sw).matchAll(/"\.\/([^"]+)"/g)].map((m) => decodeURIComponent(m[1]));

// 세 번 이어서 모두 같아야 도착한 것으로 본다
async function waitFor(names) {
  const deadline = Date.now() + 180_000;
  let streak = 0;
  let wrong = [];
  while (Date.now() < deadline) {
    const same = await Promise.all(names.map((n) => get(n).then((body) => body.equals(readFileSync(join(dist, n))), () => false)));
    wrong = names.filter((_, i) => !same[i]);
    streak = wrong.length ? 0 : streak + 1;
    if (streak === 3) return;
    await sleep(3000);
  }
  throw new Error(`아직 도착하지 않은 파일: ${wrong.join(', ') || '응답이 오락가락합니다'}`);
}

function upload(folder) {
  const args = ['--yes', WRANGLER, 'pages', 'deploy', folder, '--project-name', 'readable-pdf', '--branch', 'main', '--commit-dirty=true'];
  const { status } = spawnSync('npx', args, { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  if (status !== 0) throw new Error('wrangler가 실패했습니다');
}

if (!PAGE.every((f) => existsSync(join(dist, f)))) throw new Error('dist가 없습니다. 먼저 npm run build를 실행하세요');
const work = mkdtempSync(join(tmpdir(), 'readable-pdf-'));
try {
  const stage = join(work, 'site');
  cpSync(dist, stage, { recursive: true });

  const [livePage, liveWorker] = await Promise.all(PAGE.map(get));
  const liveFiles = filesIn(liveWorker);
  if (!liveFiles.some((f) => f.startsWith('app/'))) throw new Error('공개된 사이트의 파일 목록을 읽지 못했습니다');
  for (const name of liveFiles) {
    const to = resolve(stage, name);
    if (!to.startsWith(stage + sep)) throw new Error(`이상한 파일 경로: ${name}`);
    if (existsSync(to)) continue;
    const body = await get(name);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, body);
    console.log(`예전 파일 유지: ${name}`);
  }

  const fresh = filesIn(readFileSync(join(dist, 'sw.js'))).filter((f) => f.startsWith('app/') && !liveFiles.includes(f));
  if (fresh.length) {
    console.log(`1단계: 새 파일 ${fresh.length}개\n  ${fresh.join('\n  ')}`);
    writeFileSync(join(stage, 'index.html'), livePage);
    writeFileSync(join(stage, 'sw.js'), liveWorker);
    upload(stage);
    await waitFor(fresh);
    await sleep(SETTLE_MS);
    await waitFor(fresh);
  }

  console.log('2단계: 첫 화면 교체');
  for (const f of PAGE) cpSync(join(dist, f), join(stage, f));
  upload(stage);
  await waitFor([...PAGE, ...fresh]);
  console.log(`배포했습니다: ${SITE}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
