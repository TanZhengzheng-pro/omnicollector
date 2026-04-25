import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import http from 'http';
import https from 'https';
import fs from 'fs';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const apiKey = env.VITE_BIGMODEL_API_KEY;
  const notionToken = env.NOTION_API_TOKEN || env.VITE_NOTION_API_TOKEN;
  const proxyHeaders = apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined;
  const xhsCookie = env.VITE_XHS_COOKIE;
  const NOTION_VERSION = '2022-06-28';
  const NOTION_PLATFORM_OPTIONS = ['YouTube', 'B站', '小红书', '其他'];
  const NOTION_PATH_OPTIONS = ['Snack', 'Inspire', 'Explore', 'Train', 'Study', 'Library', 'Pending'];
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
  const MOBILE_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

  const imgProxyPlugin = () => ({
    name: 'img-proxy',
    configureServer(server: any) {
      const xhsCacheDir = path.resolve(__dirname, '.runtime', 'xhs-cache');
      const xhsIndexPath = path.join(xhsCacheDir, 'index.json');

      const readRequestBody = (req: any): Promise<string> =>
        new Promise((resolve, reject) => {
          let raw = '';
          req.on('data', (chunk: Buffer | string) => {
            raw += chunk.toString();
            if (raw.length > 1024 * 1024) {
              reject(new Error('payload too large'));
              req.destroy();
            }
          });
          req.on('end', () => resolve(raw));
          req.on('error', reject);
        });

      const respondJson = (res: any, statusCode: number, payload: unknown) => {
        res.statusCode = statusCode;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
      };

      const parseJsonBody = async (req: any) => {
        const raw = await readRequestBody(req);
        return raw ? JSON.parse(raw) : {};
      };

      const trimText = (value: unknown) => String(value || '').trim();

      const truncateText = (value: unknown, limit = 1900) => {
        const text = trimText(value);
        if (text.length <= limit) return text;
        return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
      };

      const normalizeNotionId = (value: string) => {
        const compact = value.replace(/-/g, '').match(/[0-9a-f]{32}/i)?.[0];
        if (!compact) return null;
        return [
          compact.slice(0, 8),
          compact.slice(8, 12),
          compact.slice(12, 16),
          compact.slice(16, 20),
          compact.slice(20),
        ].join('-').toLowerCase();
      };

      const extractNotionIdFromInput = (input: string) => {
        const direct = normalizeNotionId(input);
        if (direct) return direct;
        try {
          const url = new URL(input);
          const match = `${url.pathname}${url.search}`.match(/[0-9a-f]{32}/i)?.[0];
          return match ? normalizeNotionId(match) : null;
        } catch {
          return null;
        }
      };

      const readPlainText = (nodes: any[] = []) =>
        nodes.map((node) => String(node?.plain_text || node?.text?.content || '')).join('');

      const richTextProperty = (value: unknown) => {
        const text = truncateText(value);
        return text ? { rich_text: [{ type: 'text', text: { content: text } }] } : { rich_text: [] };
      };

      const titleProperty = (value: unknown) => ({
        title: [{ type: 'text', text: { content: truncateText(value, 200) || 'Untitled' } }],
      });

      const selectProperty = (value: unknown) => {
        const text = trimText(value);
        return text ? { select: { name: text } } : { select: null };
      };

      const numberProperty = (value: unknown) => {
        const num = Number(value);
        return Number.isFinite(num) ? { number: num } : { number: null };
      };

      const dateProperty = (value: unknown) => {
        const text = trimText(value);
        return text ? { date: { start: text } } : { date: null };
      };

      const urlProperty = (value: unknown) => {
        const text = trimText(value);
        return { url: text || null };
      };

      const notionHeaders = () => ({
        Authorization: `Bearer ${notionToken}`,
        'Content-Type': 'application/json',
        'Notion-Version': NOTION_VERSION,
      });

      const notionRequest = async (pathname: string, init: RequestInit = {}) => {
        if (!notionToken) {
          throw new Error('NOTION_API_TOKEN is missing.');
        }
        const response = await fetch(`https://api.notion.com/v1${pathname}`, {
          ...init,
          headers: {
            ...notionHeaders(),
            ...(init.headers || {}),
          },
        });
        const text = await response.text();
        const payload = text ? JSON.parse(text) : {};
        if (!response.ok) {
          const message = payload?.message || payload?.error || `Notion request failed (${response.status})`;
          throw new Error(message);
        }
        return payload;
      };

      const queryNotionDatabase = async (databaseId: string) => {
        const results: any[] = [];
        let nextCursor: string | undefined;
        do {
          const payload = await notionRequest(`/databases/${databaseId}/query`, {
            method: 'POST',
            body: JSON.stringify({
              page_size: 100,
              ...(nextCursor ? { start_cursor: nextCursor } : {}),
            }),
          });
          results.push(...(payload.results || []));
          nextCursor = payload.has_more ? payload.next_cursor : undefined;
        } while (nextCursor);
        return results;
      };

      const getDatabaseMeta = async (databaseId: string) => {
        const payload = await notionRequest(`/databases/${databaseId}`, { method: 'GET' });
        return {
          id: payload.id,
          url: payload.url || `https://www.notion.so/${String(payload.id || '').replace(/-/g, '')}`,
          title: readPlainText(payload.title || []) || 'OmniCollector 知识库',
        };
      };

      const getPageMeta = async (pageId: string) => notionRequest(`/pages/${pageId}`, { method: 'GET' });

      const createDatabaseUnderPage = async (pageId: string, databaseTitle: string) => {
        const payload = await notionRequest('/databases', {
          method: 'POST',
          body: JSON.stringify({
            parent: { type: 'page_id', page_id: pageId },
            title: [{ type: 'text', text: { content: truncateText(databaseTitle, 100) || 'OmniCollector 知识库' } }],
            properties: {
              标题: { title: {} },
              来源链接: { url: {} },
              平台: { select: { options: NOTION_PLATFORM_OPTIONS.map((name) => ({ name })) } },
              主路径: { select: { options: NOTION_PATH_OPTIONS.map((name) => ({ name })) } },
              主分类: { rich_text: {} },
              子分类: { rich_text: {} },
              主题: { rich_text: {} },
              技能: { rich_text: {} },
              标签: { rich_text: {} },
              分流标签: { rich_text: {} },
              发布者: { rich_text: {} },
              时长: { rich_text: {} },
              热度: { rich_text: {} },
              价值分: { number: { format: 'number' } },
              新颖度: { number: { format: 'number' } },
              加入时间: { date: {} },
              推荐动作: { rich_text: {} },
              内容概览: { rich_text: {} },
              关键要点: { rich_text: {} },
            },
          }),
        });
        return {
          id: payload.id,
          url: payload.url || `https://www.notion.so/${String(payload.id || '').replace(/-/g, '')}`,
          title: readPlainText(payload.title || []) || databaseTitle,
        };
      };

      const ensureTargetDatabase = async (targetInput: string, databaseId: string | undefined, databaseTitle: string) => {
        if (databaseId) {
          return getDatabaseMeta(databaseId);
        }
        const notionId = extractNotionIdFromInput(targetInput);
        if (!notionId) {
          throw new Error('请先填写 Notion 页面或数据库链接。');
        }
        try {
          return await getDatabaseMeta(notionId);
        } catch {
          await getPageMeta(notionId);
          return createDatabaseUnderPage(notionId, databaseTitle);
        }
      };

      const buildBookmarkProperties = (item: any) => ({
        标题: titleProperty(item.title),
        来源链接: urlProperty(item.url),
        平台: selectProperty(item.platform),
        主路径: selectProperty(item.primaryPath),
        主分类: richTextProperty(item.mainCategory),
        子分类: richTextProperty(item.subCategory),
        主题: richTextProperty((item.topics || []).join(' | ')),
        技能: richTextProperty((item.skills || []).join(' | ')),
        标签: richTextProperty((item.tags || []).join(' | ')),
        分流标签: richTextProperty((item.diversionTags || []).join(' | ')),
        发布者: richTextProperty(item.publisher),
        时长: richTextProperty(item.duration),
        热度: richTextProperty(item.stats),
        价值分: numberProperty(item.valueScore),
        新颖度: numberProperty(item.noveltyLevel),
        加入时间: dateProperty(item.addedAt),
        推荐动作: richTextProperty(item.recommendedAction),
        内容概览: richTextProperty(item.overview),
        关键要点: richTextProperty((item.takeaways || []).join(' | ')),
      });

      const buildBookmarkChildren = (item: any) => {
        const paragraphBlock = (text: string) => ({
          object: 'block',
          type: 'paragraph',
          paragraph: {
            rich_text: [{ type: 'text', text: { content: truncateText(text || '暂无', 1800) || '暂无' } }],
          },
        });
        const headingBlock = (text: string) => ({
          object: 'block',
          type: 'heading_2',
          heading_2: {
            rich_text: [{ type: 'text', text: { content: text } }],
          },
        });
        const bullets = Array.isArray(item.takeaways) && item.takeaways.length > 0
          ? item.takeaways.map((entry: string) => ({
              object: 'block',
              type: 'bulleted_list_item',
              bulleted_list_item: {
                rich_text: [{ type: 'text', text: { content: truncateText(entry, 1800) || '暂无' } }],
              },
            }))
          : [paragraphBlock('暂无')];
        return [
          headingBlock('内容概览'),
          paragraphBlock(item.overview || ''),
          headingBlock('关键要点'),
          ...bullets,
          headingBlock('推荐动作'),
          paragraphBlock(item.recommendedAction || ''),
        ];
      };

      server.middlewares.use('/api/xhs-capture-bridge', async (req: any, res: any) => {
        const renderHtml = (payload: any, message: string) => {
          const payloadJson = JSON.stringify(payload || {}).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OmniCollector XHS Capture</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #f7f1e3; color: #17171B; margin: 0; padding: 24px; }
    .card { max-width: 420px; margin: 40px auto; background: #fffdf7; border: 1px solid #d7ceb8; border-radius: 20px; padding: 20px; box-shadow: 0 16px 40px rgba(23,23,27,0.08); }
    h1 { font-size: 18px; margin: 0 0 10px; }
    p { margin: 0; font-size: 13px; line-height: 1.6; color: #5b5b63; }
    code { display: block; margin-top: 12px; background: #f2ecd9; border-radius: 12px; padding: 10px; font-size: 12px; color: #17171B; white-space: pre-wrap; word-break: break-word; }
  </style>
</head>
<body>
  <div class="card">
    <h1>小红书正文已发送到 OmniCollector</h1>
    <p>${message}</p>
    <code id="status"></code>
  </div>
  <script>
    (() => {
      const STORAGE_KEY = 'omni-xhs-captures-v1';
      const incoming = ${payloadJson};
      const trim = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const read = () => {
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          const parsed = raw ? JSON.parse(raw) : [];
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      };
      const noteIdMatch = trim(incoming.noteId || incoming.url || '').match(/xiaohongshu\\.com\\/explore\\/([0-9a-f]+)/i);
      const noteId = noteIdMatch?.[1] || trim(incoming.noteId || '');
      const canonicalUrl = noteId ? 'https://www.xiaohongshu.com/explore/' + noteId : trim(incoming.canonicalUrl || incoming.url || '');
      const normalized = {
        id: noteId || canonicalUrl || trim(incoming.url || ''),
        noteId: noteId || undefined,
        url: trim(incoming.url || canonicalUrl),
        canonicalUrl: canonicalUrl || undefined,
        title: trim(incoming.title || ''),
        author: trim(incoming.author || ''),
        content: trim(incoming.content || ''),
        cover: trim(incoming.cover || ''),
        capturedAt: Number(incoming.capturedAt) > 0 ? Number(incoming.capturedAt) : Date.now(),
        source: 'bookmarklet',
      };
      let items = read();
      const matchIndex = items.findIndex((item) =>
        (normalized.noteId && item?.noteId === normalized.noteId) ||
        (normalized.canonicalUrl && item?.canonicalUrl === normalized.canonicalUrl) ||
        (normalized.url && item?.url === normalized.url)
      );
      if (matchIndex >= 0) {
        items[matchIndex] = { ...items[matchIndex], ...normalized };
      } else {
        items.unshift(normalized);
      }
      items = items
        .filter((item) => item && (item.noteId || item.url))
        .sort((a, b) => Number(b.capturedAt || 0) - Number(a.capturedAt || 0))
        .slice(0, 400);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
      const status = document.getElementById('status');
      if (status) {
        status.textContent = '标题: ' + (normalized.title || '未识别') + '\\n' +
          '作者: ' + (normalized.author || '未识别') + '\\n' +
          '正文长度: ' + (normalized.content ? normalized.content.length : 0) + ' 字\\n' +
          '已缓存条数: ' + items.length;
      }
      setTimeout(() => {
        window.close();
      }, 1400);
    })();
  </script>
</body>
</html>`);
        };

        if (req.method === 'GET') {
          renderHtml({}, '请从已登录的小红书帖子页面运行采集书签。');
          return;
        }

        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end('method not allowed');
          return;
        }

        try {
          const rawBody = await readRequestBody(req);
          const payloadRaw = new URLSearchParams(rawBody).get('payload');
          const payload = payloadRaw ? JSON.parse(payloadRaw) : {};
          renderHtml(payload, '正文已缓存到本地应用，回到导入页面刷新即可。');
        } catch (error: any) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(`<p>capture failed: ${String(error?.message || error || 'bad request')}</p>`);
        }
      });

      server.middlewares.use('/api/notion/status', async (req: any, res: any) => {
        if (req.method !== 'GET') {
          respondJson(res, 405, { configured: Boolean(notionToken), message: 'method not allowed' });
          return;
        }
        respondJson(res, 200, {
          configured: Boolean(notionToken),
          message: notionToken
            ? 'Notion 同步已就绪。'
            : '未检测到 NOTION_API_TOKEN，请在本地 .env 中配置后重启开发服务器。',
        });
      });

      server.middlewares.use('/api/notion/sync', async (req: any, res: any) => {
        if (req.method !== 'POST') {
          respondJson(res, 405, { ok: false, configured: Boolean(notionToken), message: 'method not allowed' });
          return;
        }
        if (!notionToken) {
          respondJson(res, 503, {
            ok: false,
            configured: false,
            message: '未检测到 NOTION_API_TOKEN，请在本地 .env 中配置后重启开发服务器。',
          });
          return;
        }
        try {
          const payload = await parseJsonBody(req);
          const items = Array.isArray(payload?.items) ? payload.items : [];
          const targetInput = trimText(payload?.targetInput);
          const incomingDatabaseId = trimText(payload?.databaseId) || undefined;
          const databaseTitle = trimText(payload?.databaseTitle) || 'OmniCollector 知识库';
          if (items.length === 0) {
            respondJson(res, 400, {
              ok: false,
              configured: true,
              message: '没有可同步的知识条目。',
            });
            return;
          }

          const database = await ensureTargetDatabase(targetInput, incomingDatabaseId, databaseTitle);
          const existingPages = await queryNotionDatabase(database.id);
          const existingByUrl = new Map<string, string>();
          existingPages.forEach((page) => {
            const url = trimText(page?.properties?.来源链接?.url).toLowerCase();
            if (url) existingByUrl.set(url, page.id);
          });

          let created = 0;
          let updated = 0;
          let skipped = 0;

          for (const item of items) {
            const url = trimText(item?.url);
            if (!url) {
              skipped += 1;
              continue;
            }
            const properties = buildBookmarkProperties(item);
            const existingPageId = existingByUrl.get(url.toLowerCase());
            if (existingPageId) {
              await notionRequest(`/pages/${existingPageId}`, {
                method: 'PATCH',
                body: JSON.stringify({ properties }),
              });
              updated += 1;
              continue;
            }

            await notionRequest('/pages', {
              method: 'POST',
              body: JSON.stringify({
                parent: { database_id: database.id },
                properties,
                children: buildBookmarkChildren(item),
              }),
            });
            created += 1;
          }

          respondJson(res, 200, {
            ok: true,
            configured: true,
            processed: items.length,
            created,
            updated,
            skipped,
            databaseId: database.id,
            databaseUrl: database.url,
            databaseTitle: database.title,
            message: `已同步 ${items.length} 条到 Notion。`,
          });
        } catch (error: any) {
          respondJson(res, 500, {
            ok: false,
            configured: true,
            message: String(error?.message || error || 'Notion sync failed'),
          });
        }
      });

      server.middlewares.use('/api/xhs-cover', (req: any, res: any) => {
        try {
          const urlObj = new URL(req.url || '', 'http://localhost');
          const id = urlObj.searchParams.get('id');
          if (!id) {
            res.statusCode = 400;
            res.end('missing id');
            return;
          }
          if (!fs.existsSync(xhsIndexPath)) {
            res.statusCode = 404;
            res.end('xhs cache missing');
            return;
          }
          const indexRaw = fs.readFileSync(xhsIndexPath, 'utf8');
          const index = JSON.parse(indexRaw || '{}') as Record<string, { file: string; contentType: string }>;
          const entry = index[id];
          if (!entry) {
            res.statusCode = 404;
            res.end('xhs cover not found');
            return;
          }
          const filePath = path.join(xhsCacheDir, entry.file);
          if (!fs.existsSync(filePath)) {
            res.statusCode = 404;
            res.end('xhs cover file missing');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', entry.contentType || 'image/jpeg');
          fs.createReadStream(filePath).pipe(res);
        } catch {
          res.statusCode = 400;
          res.end('bad request');
        }
      });

      server.middlewares.use('/api/page-html', (req: any, res: any) => {
        try {
          const urlObj = new URL(req.url || '', 'http://localhost');
          const raw = urlObj.searchParams.get('url');
          if (!raw) {
            res.statusCode = 400;
            res.end('missing url');
            return;
          }
          const target = new URL(raw);
          const hostname = target.hostname.toLowerCase();
          const isAllowedHost =
            hostname.includes('youtube.com') ||
            hostname.includes('youtu.be') ||
            hostname.includes('bilibili.com') ||
            hostname.includes('xiaohongshu.com') ||
            hostname.includes('xhslink.com');
          if (!isAllowedHost) {
            res.statusCode = 403;
            res.end('host not allowed');
            return;
          }

          const buildHeaders = (current: URL): Record<string, string> => {
            const currentHost = current.hostname.toLowerCase();
            const headers: Record<string, string> = {
              'User-Agent': currentHost.includes('xiaohongshu.com') || currentHost.includes('xhslink.com') ? MOBILE_UA : UA,
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8,ja;q=0.7',
            };
            if (currentHost.includes('youtube.com') || currentHost.includes('youtu.be')) {
              headers.Referer = 'https://www.youtube.com/';
              headers.Origin = 'https://www.youtube.com';
            } else if (currentHost.includes('xiaohongshu.com') || currentHost.includes('xhslink.com')) {
              headers.Referer = 'https://www.xiaohongshu.com/';
              headers.Origin = 'https://www.xiaohongshu.com';
              if (xhsCookie) headers.Cookie = xhsCookie;
            } else if (currentHost.includes('bilibili.com')) {
              headers.Referer = 'https://www.bilibili.com/';
              headers.Origin = 'https://www.bilibili.com';
            }
            return headers;
          };

          const fetchHtml = (current: URL, depth: number) => {
            const client = current.protocol === 'https:' ? https : http;
            const request = client.request(
              current,
              { method: 'GET', headers: buildHeaders(current) },
              (upstream) => {
                const location = upstream.headers.location;
                if (
                  location &&
                  upstream.statusCode &&
                  upstream.statusCode >= 300 &&
                  upstream.statusCode < 400 &&
                  depth < 4
                ) {
                  const next = new URL(location, current);
                  upstream.resume();
                  fetchHtml(next, depth + 1);
                  return;
                }
                if (!upstream.statusCode || upstream.statusCode >= 400) {
                  res.statusCode = upstream.statusCode || 502;
                  res.end(`page fetch failed: ${upstream.statusCode || 502}`);
                  return;
                }
                res.statusCode = 200;
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                upstream.pipe(res);
              }
            );
            request.on('error', (err) => {
              res.statusCode = 502;
              res.end(`page fetch error: ${err.message}`);
            });
            request.end();
          };

          fetchHtml(target, 0);
        } catch {
          res.statusCode = 400;
          res.end('bad request');
        }
      });

      server.middlewares.use('/api/img-proxy', (req: any, res: any) => {
        try {
          const urlObj = new URL(req.url || '', 'http://localhost');
          const raw = urlObj.searchParams.get('url');
          const refererOverride = urlObj.searchParams.get('referer');
          if (!raw) {
            res.statusCode = 400;
            res.end('missing url');
            return;
          }
          const target = new URL(raw);
          if (!/^https?:$/.test(target.protocol)) {
            res.statusCode = 400;
            res.end('invalid protocol');
            return;
          }

          const maxRedirects = 3;
          const hostname = target.hostname.toLowerCase();
          let referer = 'https://www.bilibili.com/';
          let origin = 'https://www.bilibili.com';
          let accept = 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8';
          let secFetchSite = 'same-site';
          if (hostname.includes('xhscdn.com') || hostname.includes('xiaohongshu.com')) {
            referer = 'https://www.xiaohongshu.com/';
            origin = 'https://www.xiaohongshu.com';
            accept = 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8';
            secFetchSite = 'cross-site';
          }
          if (refererOverride) {
            referer = refererOverride;
            try {
              const refUrl = new URL(refererOverride);
              origin = `${refUrl.protocol}//${refUrl.host}`;
            } catch {
              // keep default origin
            }
          }

          const headers: Record<string, string> = {
            'User-Agent': UA,
            Referer: referer,
            Origin: origin,
            Accept: accept,
            'Sec-Fetch-Site': secFetchSite,
            'Sec-Fetch-Mode': 'no-cors',
            'Sec-Fetch-Dest': 'image',
            'Accept-Language': 'zh-CN,zh;q=0.9',
          };
          if (xhsCookie && (hostname.includes('xhscdn.com') || hostname.includes('xiaohongshu.com'))) {
            headers.Cookie = xhsCookie;
          }

          const stripAt = (input: URL): URL => {
            const urlStr = input.toString();
            const atIndex = urlStr.indexOf('@');
            if (atIndex <= 0) return input;
            return new URL(urlStr.substring(0, atIndex));
          };

          const switchProtocol = (input: URL): URL => {
            const next = new URL(input.toString());
            next.protocol = next.protocol === 'https:' ? 'http:' : 'https:';
            return next;
          };

          const fetchImage = (
            current: URL,
            depth: number,
            triedStrip = false,
            triedAltProtocol = false,
            triedAltReferer = false,
            triedMobileUa = false,
            triedNotePage = false
          ) => {
            const client = current.protocol === 'https:' ? https : http;
            const request = client.request(
              current,
              { method: 'GET', headers },
              (upstream) => {
                const status = upstream.statusCode || 0;
                const location = upstream.headers.location;
                if (location && status >= 300 && status < 400 && depth < maxRedirects) {
                  upstream.resume();
                  const nextUrl = new URL(location, current);
                  fetchImage(nextUrl, depth + 1, triedStrip, triedAltProtocol, triedAltReferer, triedMobileUa, triedNotePage);
                  return;
                }

                if (status >= 400) {
                  if (status === 404 && !triedStrip && current.toString().includes('@')) {
                    upstream.resume();
                    fetchImage(stripAt(current), depth + 1, true, triedAltProtocol, triedAltReferer, triedMobileUa, triedNotePage);
                    return;
                  }
                  if (
                    (status === 403 || status === 404) &&
                    !triedAltProtocol &&
                    current.hostname.toLowerCase().includes('xhscdn.com')
                  ) {
                    upstream.resume();
                    fetchImage(switchProtocol(current), depth + 1, triedStrip, true, triedAltReferer, triedMobileUa, triedNotePage);
                    return;
                  }
                  if (
                    status === 403 &&
                    !triedAltReferer &&
                    current.hostname.toLowerCase().includes('xhscdn.com') &&
                    !refererOverride
                  ) {
                    upstream.resume();
                    const fallbackReferer = 'https://www.xiaohongshu.com/';
                    const fallbackOrigin = 'https://www.xiaohongshu.com';
                    const previousReferer = headers.Referer;
                    const previousOrigin = headers.Origin;
                    headers.Referer = fallbackReferer;
                    headers.Origin = fallbackOrigin;
                    fetchImage(current, depth + 1, triedStrip, triedAltProtocol, true, triedMobileUa, triedNotePage);
                    headers.Referer = previousReferer;
                    headers.Origin = previousOrigin;
                    return;
                  }
                  if (
                    status === 403 &&
                    !triedMobileUa &&
                    current.hostname.toLowerCase().includes('xhscdn.com')
                  ) {
                    upstream.resume();
                    const previousUa = headers['User-Agent'];
                    headers['User-Agent'] = MOBILE_UA;
                    fetchImage(current, depth + 1, triedStrip, triedAltProtocol, triedAltReferer, true, triedNotePage);
                    headers['User-Agent'] = previousUa;
                    return;
                  }
                  if (
                    status === 403 &&
                    !triedNotePage &&
                    refererOverride &&
                    current.hostname.toLowerCase().includes('xhscdn.com')
                  ) {
                    upstream.resume();
                    try {
                      const noteUrl = new URL(refererOverride);
                      const noteHeaders: Record<string, string> = {
                        ...headers,
                        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                        'Sec-Fetch-Dest': 'document',
                        'Sec-Fetch-Mode': 'navigate',
                      };
                      const noteClient = noteUrl.protocol === 'https:' ? https : http;
                      const noteReq = noteClient.request(noteUrl, { method: 'GET', headers: noteHeaders }, (noteRes) => {
                        const chunks: Buffer[] = [];
                        let total = 0;
                        const maxSize = 1024 * 1024;
                        noteRes.on('data', (chunk) => {
                          total += chunk.length;
                          if (total <= maxSize) chunks.push(chunk);
                        });
                        noteRes.on('end', () => {
                          const html = Buffer.concat(chunks).toString('utf8');
                          const match =
                            html.match(/<meta\\s+property=\"og:image\"\\s+content=\"([^\"]+)\"/i) ||
                            html.match(/<meta\\s+property=\"og:image:url\"\\s+content=\"([^\"]+)\"/i) ||
                            html.match(/<meta\\s+name=\"twitter:image\"\\s+content=\"([^\"]+)\"/i);
                          const imgUrl = match?.[1];
                          if (!imgUrl) {
                            res.statusCode = 403;
                            res.end('upstream error: 403 (xhs hotlink blocked)');
                            return;
                          }
                          try {
                            const next = new URL(imgUrl);
                            fetchImage(next, depth + 1, triedStrip, triedAltProtocol, triedAltReferer, triedMobileUa, true);
                          } catch {
                            res.statusCode = 400;
                            res.end('invalid image url');
                          }
                        });
                      });
                      noteReq.on('error', () => {
                        res.statusCode = 403;
                        res.end('upstream error: 403 (xhs hotlink blocked)');
                      });
                      noteReq.end();
                    } catch {
                      res.statusCode = 403;
                      res.end('upstream error: 403 (xhs hotlink blocked)');
                    }
                    return;
                  }
                  if (status === 403 && hostname.includes('xhscdn.com')) {
                    res.statusCode = 403;
                    res.end('upstream error: 403 (xhs hotlink blocked)');
                    upstream.resume();
                    return;
                  }
                  res.statusCode = status;
                  res.end(`upstream error: ${status}`);
                  upstream.resume();
                  return;
                }

                const contentType = String(upstream.headers['content-type'] || '').toLowerCase();
                if (contentType.includes('text/html') && hostname.includes('xiaohongshu.com')) {
                  const chunks: Buffer[] = [];
                  let total = 0;
                  const maxSize = 512 * 1024;
                  upstream.on('data', (chunk) => {
                    total += chunk.length;
                    if (total <= maxSize) chunks.push(chunk);
                  });
                  upstream.on('end', () => {
                    const html = Buffer.concat(chunks).toString('utf8');
                    const match =
                      html.match(/<meta\\s+property=\"og:image\"\\s+content=\"([^\"]+)\"/i) ||
                      html.match(/<meta\\s+property=\"og:image:url\"\\s+content=\"([^\"]+)\"/i) ||
                      html.match(/<meta\\s+name=\"twitter:image\"\\s+content=\"([^\"]+)\"/i);
                    const imgUrl = match?.[1];
                    if (!imgUrl) {
                      res.statusCode = 404;
                      res.end('xhs image not found');
                      return;
                    }
                    try {
                      const next = new URL(imgUrl);
                      fetchImage(next, depth + 1);
                    } catch {
                      res.statusCode = 400;
                      res.end('invalid image url');
                    }
                  });
                  return;
                }

                if (contentType) res.setHeader('Content-Type', contentType);
                res.statusCode = 200;
                upstream.pipe(res);
              }
            );
            request.on('error', (err) => {
              res.statusCode = 502;
              res.end(`proxy error: ${err.message}`);
            });
            request.end();
          };

          fetchImage(target, 0);
        } catch {
          res.statusCode = 400;
          res.end('bad request');
        }
      });
    },
  });

  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
      proxy: {
        '/api/bigmodel': {
          target: 'https://open.bigmodel.cn',
          changeOrigin: true,
          secure: true,
          headers: proxyHeaders,
          rewrite: (path) => path.replace(/^\/api\/bigmodel/, '/api/paas/v4'),
        },
        '/api/bili': {
          target: 'https://api.bilibili.com',
          changeOrigin: true,
          secure: true,
          headers: {
            Referer: 'https://www.bilibili.com/',
            'User-Agent': 'Mozilla/5.0',
          },
          rewrite: (path) => path.replace(/^\/api\/bili/, ''),
        },
        '/api/bili-page': {
          target: 'https://www.bilibili.com',
          changeOrigin: true,
          secure: true,
          headers: {
            Referer: 'https://www.bilibili.com/',
            'User-Agent': 'Mozilla/5.0',
          },
          rewrite: (path) => path.replace(/^\/api\/bili-page/, ''),
        },
        '/api/bili-img-i0': {
          target: 'https://i0.hdslb.com',
          changeOrigin: true,
          secure: true,
          headers: {
            Referer: 'https://www.bilibili.com/',
            'User-Agent': 'Mozilla/5.0',
          },
          rewrite: (path) => path.replace(/^\/api\/bili-img-i0/, ''),
        },
        '/api/bili-img-i1': {
          target: 'https://i1.hdslb.com',
          changeOrigin: true,
          secure: true,
          headers: {
            Referer: 'https://www.bilibili.com/',
            'User-Agent': 'Mozilla/5.0',
          },
          rewrite: (path) => path.replace(/^\/api\/bili-img-i1/, ''),
        },
        '/api/bili-img-i2': {
          target: 'https://i2.hdslb.com',
          changeOrigin: true,
          secure: true,
          headers: {
            Referer: 'https://www.bilibili.com/',
            'User-Agent': 'Mozilla/5.0',
          },
          rewrite: (path) => path.replace(/^\/api\/bili-img-i2/, ''),
        },
        '/api/bili-img-i3': {
          target: 'https://i3.hdslb.com',
          changeOrigin: true,
          secure: true,
          headers: {
            Referer: 'https://www.bilibili.com/',
            'User-Agent': 'Mozilla/5.0',
          },
          rewrite: (path) => path.replace(/^\/api\/bili-img-i3/, ''),
        },
        '/api/bili-img-i': {
          target: 'https://i.hdslb.com',
          changeOrigin: true,
          secure: true,
          headers: {
            Referer: 'https://www.bilibili.com/',
            'User-Agent': 'Mozilla/5.0',
          },
          rewrite: (path) => path.replace(/^\/api\/bili-img-i/, ''),
        },
        '/api/youtube-oembed': {
          target: 'https://www.youtube.com',
          changeOrigin: true,
          secure: true,
          rewrite: (path) => path.replace(/^\/api\/youtube-oembed/, '/oembed'),
        },
        '/api/ollama': {
          target: 'http://127.0.0.1:11434',
          changeOrigin: true,
          secure: false,
          rewrite: (path) => path.replace(/^\/api\/ollama/, ''),
        },
      },
    },
    plugins: [imgProxyPlugin(), react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
  };
});
