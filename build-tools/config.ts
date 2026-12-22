// Fills in numbers that come from config/levels.json (such as the level count) in the static HTML pages,
// so a page can say "%LEVEL_COUNT% levels" and never disagree with the game.
import type { Plugin } from 'vite';
import levels from '../config/levels.json';

export const levelCount = (): number => (levels as { levels: unknown[] }).levels.length;
export const fillConfig = (html: string): string => html.replaceAll('%LEVEL_COUNT%', String(levelCount()));

export function configValues(): Plugin {
  return { name: 'hydro-config', transformIndexHtml: { order: 'pre', handler: fillConfig } };
}
