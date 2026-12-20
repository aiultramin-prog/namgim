#!/usr/bin/env node
/**
 * git 없이 GitHub CLI(gh)만으로 작업 폴더를 저장소에 커밋한다.
 *   node scripts/gh-push.mjs <owner/repo> "<커밋 메시지>" [branch=main]
 * - .gitignore의 기본 제외(node_modules, dist, release 등)를 따른다.
 * - 바뀐 파일만 업로드한다(로컬에서 git blob sha를 계산해 원격 트리와 비교).
 * - 인증은 gh가 맡는다. 이 스크립트는 토큰을 읽거나 출력하지 않는다.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const [repo, message, branch = 'main'] = process.argv.slice(2);
if (!repo || !message) {
  console.error('사용법: node scripts/gh-push.mjs <owner/repo> "<메시지>" [branch]');
  process.exit(2);
}
const GH = process.env.GH_BIN || (process.platform === 'win32' ? 'C:\\Program Files\\GitHub CLI\\gh.exe' : 'gh');
const ROOT = process.cwd();
const SKIP = new Set(['node_modules', 'dist', 'dev-dist', 'release', '.vite', 'coverage', '.git', '.claude']);

function gh(args, input) {
  const r = spawnSync(GH, ['api', ...args], {
    input: input === undefined ? undefined : JSON.stringify(input),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    const err = new Error(`gh api ${args.join(' ')} 실패: ${(r.stderr || r.stdout || '').trim().slice(0, 400)}`);
    err.stdout = r.stdout;
    throw err;
  }
  return r.stdout ? JSON.parse(r.stdout) : null;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name === '.DS_Store' || name.endsWith('.log')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const blobSha = (buf) => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

const files = walk(ROOT).map((p) => {
  const buf = readFileSync(p);
  return { path: relative(ROOT, p).split(sep).join('/'), buf, sha: blobSha(buf) };
});

let parent = null;
const remote = new Map();
try {
  parent = gh([`repos/${repo}/git/ref/heads/${branch}`]).object.sha;
  const commit = gh([`repos/${repo}/git/commits/${parent}`]);
  const tree = gh([`repos/${repo}/git/trees/${commit.tree.sha}?recursive=1`]);
  for (const e of tree.tree) if (e.type === 'blob') remote.set(e.path, e.sha);
} catch (e) {
  if (!String(e.message).includes('404') && !String(e.message).includes('409')) throw e;
}

let uploaded = 0;
const entries = [];
for (const f of files) {
  if (remote.get(f.path) !== f.sha) {
    const b = gh(['--method', 'POST', `repos/${repo}/git/blobs`, '--input', '-'], {
      content: f.buf.toString('base64'),
      encoding: 'base64',
    });
    if (b.sha !== f.sha) throw new Error(`blob sha 불일치: ${f.path}`);
    uploaded++;
  }
  const exec = f.path.endsWith('.sh') ? '100755' : '100644';
  entries.push({ path: f.path, mode: exec, type: 'blob', sha: f.sha });
}

const removed = [...remote.keys()].filter((p) => !files.some((f) => f.path === p));
if (!uploaded && !removed.length && parent) {
  console.log('바뀐 파일이 없어요. 커밋하지 않았어요.');
  process.exit(0);
}

const tree = gh(['--method', 'POST', `repos/${repo}/git/trees`, '--input', '-'], { tree: entries });
const commit = gh(['--method', 'POST', `repos/${repo}/git/commits`, '--input', '-'], {
  message,
  tree: tree.sha,
  parents: parent ? [parent] : [],
});
if (parent) {
  gh(['--method', 'PATCH', `repos/${repo}/git/refs/heads/${branch}`, '--input', '-'], { sha: commit.sha, force: false });
} else {
  gh(['--method', 'POST', `repos/${repo}/git/refs`, '--input', '-'], { ref: `refs/heads/${branch}`, sha: commit.sha });
}
console.log(`커밋 ${commit.sha.slice(0, 7)} — 파일 ${files.length}개 중 ${uploaded}개 업로드, 삭제 ${removed.length}개`);
