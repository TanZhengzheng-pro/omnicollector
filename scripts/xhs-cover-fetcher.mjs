import fs from 'fs';
import path from 'path';

const WORKDIR = process.cwd();
const RUNTIME_DIR = path.resolve(WORKDIR, '.runtime', 'xhs-cache');
const INDEX_PATH = path.join(RUNTIME_DIR, 'index.json');
const NOTE_RE = /xiaohongshu\.com\/explore\/([0-9a-f]+)/i;

const loadDotEnv = () => {
  const envPath = path.resolve(WORKDIR, '.env.local');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  raw.split(/\r?\n/).forEach((line) => {
    if (!line || line.trim().startsWith('#')) return;
    const idx = line.indexOf('=');
    if (idx <= 0) return;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key && !(key in process.env)) process.env[key] = val;
  });
};

loadDotEnv();

const ensureDir = (dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
};

const parseCsvLine = (line) => {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      const next = line[i + 1];
      if (inQuotes && next === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells.map((cell) => cell.replace(/^"|"$/g, '').trim());
};

const parseCSV = (text) => {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) return { headers: [], data: [] };
  const headers = parseCsvLine(lines[0]);
  const data = lines.slice(1).map(parseCsvLine);
  return { headers, data };
};

const normalizeHeader = (value) =>
  String(value || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\u2060]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const extractNoteId = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const m = raw.match(NOTE_RE);
  return m?.[1] || null;
};

const loadIndex = () => {
  if (!fs.existsSync(INDEX_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8') || '{}');
  } catch {
    return {};
  }
};

const saveIndex = (index) => {
  fs.writeFileSync(INDEX_PATH, JSON.stringify(index, null, 2), 'utf8');
};

const cookieString = process.env.VITE_XHS_COOKIE || '';
if (!cookieString) {
  console.error('Missing VITE_XHS_COOKIE env var.');
  process.exit(1);
}

const args = process.argv.slice(2);
const force = args.includes('--force');
const csvFiles = args.filter((x) => x !== '--force');
if (csvFiles.length === 0) {
  console.error('Usage: node scripts/xhs-cover-fetcher.mjs <csv1> <csv2> ...');
  process.exit(1);
}

ensureDir(RUNTIME_DIR);
const index = loadIndex();

const parseCookies = (cookieStr) =>
  cookieStr
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq < 0) return null;
      return { name: pair.slice(0, eq), value: pair.slice(eq + 1) };
    })
    .filter(Boolean);

const cookies = parseCookies(cookieString).map((c) => ({
  ...c,
  domain: '.xiaohongshu.com',
  path: '/',
}));

const run = async () => {
  const browserPath =
    process.env.PLAYWRIGHT_BROWSERS_PATH || 'C:\\\\Temp\\\\pw-browsers';
  process.env.PLAYWRIGHT_BROWSERS_PATH = browserPath;

  const { chromium } = await import('playwright');
  let browser;
  try {
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
  } catch {
    browser = await chromium.launch({ headless: true });
  }
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  });
  await context.addCookies(cookies);

  for (const file of csvFiles) {
    const full = path.resolve(WORKDIR, file);
    if (!fs.existsSync(full)) {
      console.warn(`Skip missing file: ${file}`);
      continue;
    }
    const content = fs.readFileSync(full, 'utf8');
    const { headers, data } = parseCSV(content);
    const linkIdx = headers.findIndex((h) =>
      ['链接', 'url', 'link'].some((x) => normalizeHeader(h).includes(normalizeHeader(x)))
    );
    const coverIdx = headers.findIndex((h) =>
      ['封面图', '封面链接', 'cover', 'thumbnail', 'image'].some((x) =>
        normalizeHeader(h).includes(normalizeHeader(x))
      )
    );

    for (const row of data) {
      const link = linkIdx >= 0 ? row[linkIdx] : '';
      const cover = coverIdx >= 0 ? row[coverIdx] : '';
      const noteId = extractNoteId(link) || extractNoteId(cover);
      if (!noteId) continue;
      if (index[noteId] && !force) continue;

      const noteUrl = `https://www.xiaohongshu.com/explore/${noteId}`;
      let cached = false;
      for (let attemptNote = 0; attemptNote < 2 && !cached; attemptNote += 1) {
        const page = await context.newPage();
        try {
          await page.goto(noteUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
          try {
            await page.waitForLoadState('networkidle', { timeout: 5000 });
          } catch {
            // ignore
          }
          let html = '';
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              await page.waitForTimeout(1000 + attempt * 500);
              html = await page.content();
              break;
            } catch {
              if (attempt === 2) throw new Error('page content unavailable');
            }
          }
          const candidates = new Set();
          const metaMatch =
            html.match(/<meta\\s+property=\"og:image\"\\s+content=\"([^\"]+)\"/i) ||
            html.match(/<meta\\s+property=\"og:image:url\"\\s+content=\"([^\"]+)\"/i) ||
            html.match(/<meta\\s+name=\"twitter:image\"\\s+content=\"([^\"]+)\"/i);
          if (metaMatch?.[1]) candidates.add(metaMatch[1]);
          const regexUrls = html.match(/https?:\/\/[^"'\\s]+xhscdn\.com[^"'\\s]+/gi) || [];
          regexUrls.forEach((u) => candidates.add(u));

          const domCandidates = await page.evaluate(() => {
            const urls = new Set();
            const imgs = Array.from(document.querySelectorAll('img'));
            imgs.forEach((img) => {
              const src = img.getAttribute('src') || img.getAttribute('data-src');
              if (src && src.includes('xhscdn.com')) urls.add(src);
            });
            const elems = Array.from(document.querySelectorAll('[style]'));
            elems.forEach((el) => {
              const style = el.getAttribute('style') || '';
              const match = style.match(/url\\(([^)]+)\\)/i);
              if (match?.[1] && match[1].includes('xhscdn.com')) {
                urls.add(match[1].replace(/^["'`]+|["'`]+$/g, ''));
              }
            });
            return Array.from(urls);
          });
          domCandidates.forEach((u) => candidates.add(u));

          const pickBestImage = (items) => {
            const arr = Array.from(items || []);
            if (arr.length === 0) return null;
            const score = (url) => {
              let s = 0;
              const u = String(url || '');
              if (!u.includes('xhscdn.com')) s -= 5;
              if (u.includes('logo') || u.includes('xhs')) s -= 3;
              if (u.includes('1040g') || u.includes('1080')) s += 4;
              if (u.includes('nc_n_webp') || u.includes('webp')) s += 2;
              if (u.includes('avatar') || u.includes('icon')) s -= 4;
              s += Math.min(u.length / 50, 4);
              return s;
            };
            return arr.sort((a, b) => score(b) - score(a))[0];
          };

          const ogImage = pickBestImage(candidates);
          if (!ogImage) {
            await page.close();
            continue;
          }
          const resp = await context.request.get(ogImage, { timeout: 60000 });
          if (!resp.ok()) {
            await page.close();
            continue;
          }
          const contentType = resp.headers()['content-type'] || 'image/jpeg';
          const buffer = await resp.body();
          const ext = contentType.includes('png')
            ? 'png'
            : contentType.includes('webp')
            ? 'webp'
            : contentType.includes('avif')
            ? 'avif'
            : 'jpg';
          const filename = `${noteId}.${ext}`;
          fs.writeFileSync(path.join(RUNTIME_DIR, filename), buffer);
          index[noteId] = { file: filename, contentType };
          saveIndex(index);
          await page.close();
          console.log(`cached ${noteId} -> ${filename}`);
          cached = true;
        } catch (err) {
          await page.close();
          if (attemptNote === 1) console.warn(`failed ${noteId}: ${err.message || err}`);
        }
      }
    }
  }

  await browser.close();
};

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
