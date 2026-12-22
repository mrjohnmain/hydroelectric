import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { seo } from './build-tools/seo';
import { configValues } from './build-tools/config';
import { devApi } from './build-tools/devapi';

// A small multi-page site: landing page, the game itself, the parts guide, the science explainer and the about page.
// base './' keeps every link relative, so the built site works from any folder or sub-path.
export default defineConfig({
  base: './',
  plugins: [configValues(), seo(process.env.SITE_URL), devApi()],
  build: {
    rollupOptions: {
      input: {
        home: resolve(__dirname, 'index.html'),
        play: resolve(__dirname, 'play/index.html'),
        guide: resolve(__dirname, 'guide/index.html'),
        science: resolve(__dirname, 'science/index.html'),
        about: resolve(__dirname, 'about/index.html'),
        admin: resolve(__dirname, 'admin/index.html'),
      },
    },
  },
});
