#!/usr/bin/env node
// Generate responsive WebP derivatives for remote cos.jiahongw.com images and
// upload them under the `opt/` prefix of the R2 bucket. Writes a manifest that
// Hugo templates read from data/imgv.json.
//
// Usage: node optimize-images.mjs --repo <site-dir> [--dry-run] [--upload] [--limit N] [--only <regex>]
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const args = process.argv.slice(2);
const getArg = (name, def = null) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1]?.startsWith('--') ? true : args[i + 1] ?? true) : def;
};
const REPO = path.resolve(getArg('--repo', '.'));
const DRY = args.includes('--dry-run');
const UPLOAD = args.includes('--upload');
const LIMIT = getArg('--limit') ? parseInt(getArg('--limit'), 10) : Infinity;
const ONLY = getArg('--only') ? new RegExp(getArg('--only')) : null;
const WORK = getArg('--work', '/tmp/image-opt');

const ACCOUNT = 'e3afbb613458022947cd9dc9f5bd6334';
const BUCKET = 'hugo-blog';
const DOMAIN = 'https://cos.jiahongw.com';
const WIDTHS = [480, 960, 1600];
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;

fs.mkdirSync(path.join(WORK, 'state'), { recursive: true });
const STATE_FILE = path.join(WORK, 'state.json');
let state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

function collectUrls() {
  const urls = new Set();
  for (const f of walk(path.join(REPO, 'content'))) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(/https?:\/\/cos\.jiahongw\.com\/[^\s\)"'<>]+/g)) {
      let u = m[0].replace(/[.,;，。；]+$/u, '');
      urls.add(u);
    }
  }
  return [...urls].sort();
}

const encodedKey = (key) => key.split('/').map(encodeURIComponent).join('/');

function derivativeNames(url) {
  const u = new URL(url);
  const decodedPath = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  const ext = path.posix.extname(decodedPath);
  if (!/\.(jpe?g|png|webp)$/i.test(ext)) return null;
  const stem = decodedPath.slice(0, -ext.length);
  return WIDTHS.map((w) => {
    const key = `opt/${stem}-${w}.webp`;
    return { w, key, url: `${DOMAIN}/${encodedKey(key)}` };
  });
}

async function fetchBuffer(url, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw lastErr;
}

async function upload(key, buf, tries = 4) {
  if (DRY || !UPLOAD) return { skipped: true };
  if (!TOKEN) throw new Error('CLOUDFLARE_API_TOKEN not set');
  const api = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}/objects/${encodedKey(key)}`;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(api, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'image/webp' },
        body: buf,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
      const payload = JSON.parse(text);
      if (payload.success !== true) throw new Error('API failure ' + text.slice(0, 200));
      return { ok: true };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw lastErr;
}

async function processUrl(url) {
  const names = derivativeNames(url);
  if (!names) return { url, skipped: 'not-raster' };
  const prior = state[url];
  if (prior && prior.status === 'done' && (!UPLOAD || prior.uploaded)) {
    return prior;
  }
  const buf = await fetchBuffer(url);
  const img = sharp(buf, { failOn: 'none' }).rotate();
  const meta = await img.metadata();
  let W = meta.width, H = meta.height;
  if (meta.orientation >= 5 && meta.orientation <= 8) [W, H] = [H, W];
  if (!W || !H) throw new Error('no dimensions');
  const isPng = meta.format === 'png';
  const variants = {};
  const uploaded = {};
  let before = buf.length;
  let after = 0;
  for (const n of names) {
    if (W < n.w * 1.02) continue; // don't upscale
    const out = await sharp(buf, { failOn: 'none' })
      .rotate()
      .resize({ width: n.w, withoutEnlargement: true })
      .webp({ quality: isPng ? 85 : 80, effort: 4 })
      .toBuffer();
    variants[n.w] = { url: n.url, bytes: out.length };
    after += out.length;
    if (!DRY) {
      const dest = path.join(WORK, 'out', n.key);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, out);
    }
    await upload(n.key, out);
    uploaded[n.w] = true;
  }
  if (!Object.keys(variants).length) {
    const rec = { status: 'done', skipped: 'no-variants', w: W, h: H, before };
    state[url] = rec; return rec;
  }
  const rec = { status: 'done', w: W, h: H, before, after, variants, uploaded: UPLOAD ? true : undefined };
  state[url] = rec;
  return rec;
}

async function runPool(items, worker, concurrency) {
  const results = new Array(items.length);
  let next = 0, done = 0;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = await worker(items[i], i);
      } catch (e) {
        results[i] = { error: String(e?.message || e) };
        console.error('FAIL', items[i], e?.message || e);
      }
      done++;
      if (done % 10 === 0 || done === items.length) {
        const el = ((Date.now() - t0) / 1000).toFixed(0);
        console.log(`progress ${done}/${items.length} (${el}s)`);
        saveState();
      }
    }
  }));
  saveState();
  return results;
}

const all = collectUrls();
const urls = all.filter((u) => (!ONLY || ONLY.test(u))).slice(0, LIMIT);
console.log(`total urls ${all.length}, processing ${urls.length}, dry=${DRY}, upload=${UPLOAD}`);

let ok = 0, fail = 0;
await runPool(urls, async (url) => {
  try {
    const rec = await processUrl(url);
    if (rec.status === 'done') ok++; else fail++;
    return rec;
  } catch (e) { fail++; throw e; }
}, 4);

// Always merge a full manifest from state + all urls
const manifest = {};
let beforeAll = 0, afterAll = 0, count = 0, skipped = 0;
for (const url of all) {
  const r = state[url];
  if (!r || r.status !== 'done') continue;
  if (!r.variants) { skipped++; continue; }
  const v = {};
  for (const [w, info] of Object.entries(r.variants)) v[w] = info.url;
  manifest[url] = { w: r.w, h: r.h, v };
  beforeAll += r.before; afterAll += r.after; count++;
}
if (!DRY) {
  const out = JSON.stringify(manifest, null, 0).replace(/\},\"/g, '},\n"');
  fs.writeFileSync(path.join(REPO, 'data', 'imgv.json'), out + '\n');
}
const recSummary = [];
for (const u of Object.keys(state)) {
  const r = state[u];
  if (r && r.status === 'done' && r.variants) recSummary.push({ u, b: r.before, a: r.after });
}
console.log(JSON.stringify({ processed: urls.length, ok, fail, manifestEntries: count, skipped, beforeMB: +(beforeAll / 1048576).toFixed(1), afterMB: +(afterAll / 1048576).toFixed(1) }, null, 2));
