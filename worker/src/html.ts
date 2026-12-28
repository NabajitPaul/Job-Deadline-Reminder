// Turns untrusted HTML into plain text + a few structured bits. Nothing is ever executed or rendered:
// scripts/styles/iframes are dropped and everything else is reduced to text.
import { Parser } from 'htmlparser2';

export interface ParsedPage {
  title: string;
  ogTitle: string;
  siteName: string;
  description: string;
  h1: string[];
  text: string;
  links: { href: string; text: string }[];
}

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'canvas', 'object', 'embed']);
const BLOCK = new Set([
  'p', 'div', 'br', 'li', 'ul', 'ol', 'tr', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article',
  'header', 'footer', 'nav', 'aside', 'form', 'dl', 'dt', 'dd', 'blockquote', 'pre', 'hr', 'thead', 'tbody',
  'tfoot', 'caption', 'main', 'fieldset',
]);
const MAX_TEXT = 400_000;
const MAX_LINKS = 400;

export function parseHtml(html: string): ParsedPage {
  let skipDepth = 0;
  let inTitle = false;
  let inH1 = false;
  let aHref: string | null = null;
  let aText = '';
  let title = '';
  let h1Cur = '';
  const h1: string[] = [];
  const links: { href: string; text: string }[] = [];
  const meta: Record<string, string> = {};
  let out = '';

  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (SKIP.has(name)) { skipDepth++; return; }
        if (skipDepth) return;
        if (name === 'title') inTitle = true;
        if (name === 'h1') { inH1 = true; h1Cur = ''; }
        if (name === 'meta') {
          const key = (attrs.property || attrs.name || '').toLowerCase();
          if (key && attrs.content) meta[key] = attrs.content;
        }
        if (name === 'a' && attrs.href && links.length < MAX_LINKS) { aHref = attrs.href; aText = ''; }
        if (BLOCK.has(name)) out += '\n';
      },
      ontext(t) {
        if (skipDepth) return;
        if (inTitle) title += t;
        if (inH1) h1Cur += t;
        if (aHref !== null) aText += t;
        if (out.length < MAX_TEXT) out += t.replace(/\s+/g, ' ');
      },
      onclosetag(name) {
        if (SKIP.has(name)) { if (skipDepth) skipDepth--; return; }
        if (skipDepth) return;
        if (name === 'title') inTitle = false;
        if (name === 'h1') { inH1 = false; const v = h1Cur.replace(/\s+/g, ' ').trim(); if (v) h1.push(v); }
        if (name === 'a' && aHref !== null) {
          links.push({ href: aHref.trim(), text: aText.replace(/\s+/g, ' ').trim() });
          aHref = null;
        }
        if (name === 'td' || name === 'th') out += ' | ';
        if (BLOCK.has(name)) out += '\n';
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();

  const lines = out
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').replace(/(\s*\|\s*)+$/g, '').replace(/^\s*\|\s*/, '').trim())
    .filter(Boolean);

  return {
    title: title.replace(/\s+/g, ' ').trim(),
    ogTitle: (meta['og:title'] || '').trim(),
    siteName: (meta['og:site_name'] || '').trim(),
    description: (meta['og:description'] || meta['description'] || '').trim(),
    h1,
    text: lines.join('\n'),
    links,
  };
}
