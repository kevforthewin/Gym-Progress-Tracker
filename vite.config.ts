import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// BASE_PATH wird im GitHub-Pages-Workflow gesetzt (z. B. "/Gym-Progress-Tracker/").
const base = process.env.BASE_PATH ?? '/';

export default defineConfig({
  base,
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      // public/scanner ist eine eigene App mit eigenem Service Worker.
      workbox: { globIgnores: ['scanner/**'], navigateFallbackDenylist: [/\/scanner(\/|$)/] },
      manifest: {
        name: 'Gym Progress Tracker',
        short_name: 'GymTrack',
        description: 'Persönliches Trainings-Tracking je Gym und Gerät',
        lang: 'de',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        display: 'standalone',
        start_url: base,
        scope: base,
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
});
