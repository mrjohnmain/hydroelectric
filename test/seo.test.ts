import { describe, it, expect } from 'vitest';
import { normaliseSite, sitemap, robots, addCanonical, seo, PAGES } from '../build-tools/seo';

describe('SEO build step', () => {
  it('does nothing without SITE_URL', () => {
    expect(normaliseSite(undefined)).toBeNull(); expect(normaliseSite('')).toBeNull();
    const p = seo(undefined) as any; const h = p.transformIndexHtml.handler('<head></head>', { path: '/index.html' });
    expect(h).toBe('<head></head>');
    const emitted: unknown[] = []; p.generateBundle.call({ emitFile: (f: unknown) => emitted.push(f) }); expect(emitted).toEqual([]);
  });
  it('normalises the address, including a sub-path, and rejects nonsense', () => {
    expect(normaliseSite('https://example.com/')).toBe('https://example.com');
    expect(normaliseSite('https://example.com/hydro//')).toBe('https://example.com/hydro');
    expect(() => normaliseSite('example.com')).toThrow(/full address/);
    expect(() => normaliseSite('ftp://example.com')).toThrow(/https/);
  });
  it('lists every page in the sitemap and points robots.txt at it, keeping the API out', () => {
    const s = sitemap('https://e.com'); for (const p of PAGES) expect(s).toContain(`<loc>https://e.com/${p}</loc>`);
    expect(robots('https://e.com')).toMatch(/Disallow: \/api\/\nDisallow: \/admin\/[\s\S]*Sitemap: https:\/\/e\.com\/sitemap\.xml/);
  });
  it('adds canonical and og:url, and emits files when SITE_URL is set', () => {
    expect(addCanonical('<head></head>', 'https://e.com', '/play/index.html')).toContain('<link rel="canonical" href="https://e.com/play/" />');
    expect(addCanonical('<head></head>', 'https://e.com', '/index.html')).toContain('content="https://e.com/"');
    const p = seo('https://e.com') as any;
    expect(p.transformIndexHtml.handler('<head></head>', { path: '/about/index.html' })).toContain('https://e.com/about/');
    const emitted: { fileName: string }[] = []; p.generateBundle.call({ emitFile: (f: { fileName: string }) => emitted.push(f) });
    expect(emitted.map(e => e.fileName)).toEqual(['sitemap.xml', 'robots.txt']);
  });
});
