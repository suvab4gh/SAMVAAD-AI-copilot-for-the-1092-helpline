import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// No secrets are injected into the browser bundle: every provider key stays on the server.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Set DISABLE_HMR=true when an agent/editor rewrites many files at once, to avoid reload flicker.
    hmr: process.env.DISABLE_HMR !== 'true',
  },
});
