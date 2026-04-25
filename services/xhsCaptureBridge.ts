import { extractXhsNoteId, sanitizeEvidenceText, sanitizeXhsEvidenceText } from './platformTextEnrichment';

export const XHS_CAPTURE_STORAGE_KEY = 'omni-xhs-captures-v1';
const XHS_CAPTURE_LIMIT = 400;

export type XhsCapturedNote = {
  id: string;
  noteId?: string;
  url: string;
  canonicalUrl?: string;
  title?: string;
  author?: string;
  content?: string;
  cover?: string;
  capturedAt: number;
  source: 'bookmarklet';
};

const isBrowser = typeof window !== 'undefined';

const normalizeUrl = (value?: string): string => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    url.hash = '';
    return url.toString();
  } catch {
    return raw;
  }
};

const buildCanonicalUrl = (value?: string): string | undefined => {
  const noteId = extractXhsNoteId(value);
  return noteId ? `https://www.xiaohongshu.com/explore/${noteId}` : undefined;
};

const normalizeCapturedNote = (input: Partial<XhsCapturedNote>): XhsCapturedNote | null => {
  const noteId = extractXhsNoteId(input.noteId || input.url || input.canonicalUrl || '');
  const url = normalizeUrl(input.url || input.canonicalUrl || '');
  const canonicalUrl = buildCanonicalUrl(input.canonicalUrl || input.url || noteId || '');
  if (!url && !canonicalUrl && !noteId) return null;
  const title = sanitizeEvidenceText(input.title, 240);
  const author = sanitizeEvidenceText(input.author, 120);
  const content = sanitizeXhsEvidenceText(input.content, 5000);
  const cover = normalizeUrl(input.cover || '');
  return {
    id: noteId || canonicalUrl || url,
    noteId: noteId || undefined,
    url: url || canonicalUrl || '',
    canonicalUrl,
    title,
    author,
    content,
    cover: cover || undefined,
    capturedAt: Number(input.capturedAt) > 0 ? Number(input.capturedAt) : Date.now(),
    source: 'bookmarklet',
  };
};

export const listXhsCapturedNotes = (): XhsCapturedNote[] => {
  if (!isBrowser) return [];
  try {
    const raw = window.localStorage.getItem(XHS_CAPTURE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => normalizeCapturedNote(item))
      .filter((item): item is XhsCapturedNote => Boolean(item))
      .sort((a, b) => b.capturedAt - a.capturedAt);
  } catch {
    return [];
  }
};

export const saveXhsCapturedNotes = (items: XhsCapturedNote[]): void => {
  if (!isBrowser) return;
  const normalized = items
    .map((item) => normalizeCapturedNote(item))
    .filter((item): item is XhsCapturedNote => Boolean(item))
    .sort((a, b) => b.capturedAt - a.capturedAt)
    .slice(0, XHS_CAPTURE_LIMIT);
  window.localStorage.setItem(XHS_CAPTURE_STORAGE_KEY, JSON.stringify(normalized));
};

export const clearXhsCapturedNotes = (): void => {
  if (!isBrowser) return;
  window.localStorage.removeItem(XHS_CAPTURE_STORAGE_KEY);
};

export const getXhsCapturedNoteCount = (): number => listXhsCapturedNotes().length;

export const findXhsCapturedNote = (url?: string, noteIdHint?: string): XhsCapturedNote | null => {
  const captures = listXhsCapturedNotes();
  const requestedNoteId = extractXhsNoteId(noteIdHint || url || '');
  const normalizedUrl = normalizeUrl(url);
  const canonicalUrl = buildCanonicalUrl(url);
  return (
    captures.find((item) => requestedNoteId && item.noteId === requestedNoteId) ||
    captures.find((item) => canonicalUrl && item.canonicalUrl === canonicalUrl) ||
    captures.find((item) => normalizedUrl && item.url === normalizedUrl) ||
    null
  );
};

const stringifyForBookmarklet = (input: string): string =>
  JSON.stringify(input).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');

export const buildXhsCaptureBookmarklet = (appOrigin: string): string => {
  const targetOrigin = String(appOrigin || '').replace(/\/+$/, '');
  const bridgeUrl = `${targetOrigin}/api/xhs-capture-bridge`;
  const source = `
(function(){
  var bridgeUrl=${stringifyForBookmarklet(bridgeUrl)};
  var trim=function(v){return String(v||'').replace(/\\s+/g,' ').trim();};
  var noteIdFrom=function(v){
    var text=trim(v);
    var m=text.match(/xiaohongshu\\.com\\/explore\\/([0-9a-f]+)/i);
    if(m&&m[1]) return m[1];
    return /^[0-9a-f]{16,32}$/i.test(text)?text:'';
  };
  var firstText=function(list){
    for(var i=0;i<list.length;i+=1){
      var item=list[i];
      if(!item) continue;
      if(typeof item==='string'&&trim(item)) return trim(item);
      if(item&&typeof item.content==='string'&&trim(item.content)) return trim(item.content);
      if(item&&typeof item.desc==='string'&&trim(item.desc)) return trim(item.desc);
      if(item&&typeof item.text==='string'&&trim(item.text)) return trim(item.text);
    }
    return '';
  };
  var collectText=function(root){
    if(!root) return '';
    var selectors=[
      'main [class*="content"]',
      'main [class*="desc"]',
      'article',
      'main',
      '[data-v] article'
    ];
    var parts=[];
    for(var i=0;i<selectors.length;i+=1){
      var nodes=document.querySelectorAll(selectors[i]);
      for(var j=0;j<nodes.length;j+=1){
        var text=trim(nodes[j].innerText||nodes[j].textContent||'');
        if(text&&parts.indexOf(text)===-1) parts.push(text);
      }
    }
    parts=parts.filter(function(text){ return text.length>=24; }).sort(function(a,b){return b.length-a.length;});
    return parts.slice(0,3).join('\\n\\n');
  };
  var searchState=function(){
    var state=window.__INITIAL_STATE__||window.__INITIAL_DATA__||null;
    if(!state) return {};
    var seen=new WeakSet();
    var queue=[state];
    while(queue.length){
      var current=queue.shift();
      if(!current||typeof current!=='object'||seen.has(current)) continue;
      seen.add(current);
      var title=trim(current.title||current.noteTitle||current.displayTitle||'');
      var desc=trim(current.desc||current.description||current.content||current.noteDesc||'');
      var user=current.user||current.author||current.userInfo||{};
      var author=trim(user.nickname||user.name||current.nickname||current.authorName||'');
      var noteId=noteIdFrom(current.noteId||current.id||current.noteid||'');
      var cover=trim(current.imageList&&current.imageList[0]&&current.imageList[0].urlDefault||current.cover&&current.cover.urlDefault||current.cover&&current.cover.url||'');
      if((title||desc) && (noteId||author||cover)){
        return { title:title, content:desc, author:author, noteId:noteId, cover:cover };
      }
      Object.keys(current).forEach(function(key){
        var value=current[key];
        if(value&&typeof value==='object') queue.push(value);
      });
    }
    return {};
  };
  var meta=function(selector, attr){
    var node=document.querySelector(selector);
    return trim(node ? node.getAttribute(attr||'content') : '');
  };
  var stateData=searchState();
  var contentCandidates=[stateData.content, collectText(document.querySelector('main')), meta('meta[name="description"]'), meta('meta[property="og:description"]')].filter(Boolean);
  contentCandidates=contentCandidates.map(trim).filter(Boolean).sort(function(a,b){return b.length-a.length;});
  var payload={
    noteId: stateData.noteId || noteIdFrom(location.href),
    url: location.href,
    canonicalUrl: stateData.noteId ? 'https://www.xiaohongshu.com/explore/' + stateData.noteId : location.href.split('?')[0],
    title: stateData.title || trim((document.querySelector('h1')||{}).innerText) || meta('meta[property="og:title"]') || document.title,
    author: stateData.author || meta('meta[name="author"]') || trim((document.querySelector('[class*="author"]')||{}).innerText),
    content: contentCandidates[0] || '',
    cover: stateData.cover || meta('meta[property="og:image"]'),
    capturedAt: Date.now()
  };
  var popup=window.open('about:blank','omniXhsCapture','width=420,height=520');
  if(!popup){ alert('请允许弹窗后再试一次。'); return; }
  var form=document.createElement('form');
  form.method='POST';
  form.action=bridgeUrl;
  form.target='omniXhsCapture';
  form.style.display='none';
  var input=document.createElement('textarea');
  input.name='payload';
  input.value=JSON.stringify(payload);
  form.appendChild(input);
  document.body.appendChild(form);
  form.submit();
  setTimeout(function(){ document.body.removeChild(form); }, 0);
})();`;
  return `javascript:${source.replace(/\n+/g, '')}`;
};
