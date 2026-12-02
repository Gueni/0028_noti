import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './',
  plugins: [
    preact(),
    VitePWA({
      // Two installable apps (tablet editor + PC viewer) share one service worker;
      // each HTML page links its own static manifest from /public.
      manifest: false,
      injectRegister: null,
      registerType: 'autoUpdate',
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest,mjs}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: null,
      },
    }),
  ],
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        app: 'index.html',
        viewer: 'viewer.html',
      },
    },
  },
  worker: { format: 'es' },
});
