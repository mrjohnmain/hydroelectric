// Canonical links, og:url, sitemap.xml and robots.txt: produced only when SITE_URL is set at build time
// (for example SITE_URL=https://example.com/hydro), because they need the real address of the site.
import type { Plugin } from 'vite';

export const PAGES = ['', 'play/', 'guide/', 'science/', 'about/'];

export const normaliseSite = (raw: string | undefined): string | null => {
  if (!raw) return null;
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`SITE_URL must be a full address such as https://example.com (got "${raw}")`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('SITE_URL must start with https:// or http://');
  return u.origin + u.pathname.replace(/\/+$/, '');
};

export const pageUrl = (site: string, page: string) => `${site}/${page}`;

export const sitemap = (site: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${PAGES.map(p => `  <url><loc>${pageUrl(site, p)}</loc></url>`).join('\n')}\n</urlset>\n`;

export const robots = (site: string) => `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin/\n\nSitemap: ${site}/sitemap.xml\n`;

/** Adds the canonical link and og:url to a page; `path` is the page's path inside the site ("play/index.html"). */
export function addCanonical(html: string, site: string, path: string): string {
  const url = pageUrl(site, path.replace(/^\/+/, '').replace(/index\.html$/, ''));
  return html.replace('</head>', `  <link rel="canonical" href="${url}" />\n  <meta property="og:url" content="${url}" />\n</head>`);
}

export function seo(rawSite: string | undefined): Plugin {
  const site = normaliseSite(rawSite);
  return {
    name: 'hydro-seo',
    transformIndexHtml: { order: 'post', handler: (html, ctx) => (site ? addCanonical(html, site, ctx.path) : html) },
    generateBundle() {
      if (!site) return;
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemap(site) });
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robots(site) });
    },
  };
}
