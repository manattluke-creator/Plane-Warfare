import { defineConfig } from 'vite';

// Served from https://<user>.github.io/Plane-Warfare/ on GitHub Pages.
export default defineConfig({
  base: '/Plane-Warfare/',
  server: { port: 5173 },
  preview: { port: 4173 },
  build: {
    // Older school Chromebooks run old Chrome releases: keep the syntax conservative.
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 800,
  },
});
