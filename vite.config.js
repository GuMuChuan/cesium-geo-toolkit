import { defineConfig } from 'vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'

import { cloudflare } from "@cloudflare/vite-plugin";

// Cesium ships four folders of runtime assets that are loaded at RUNTIME by URL,
// not imported by the bundler. If they are missing the globe renders black and the
// console fills with 404s for Workers/*.js. We copy them into the build output and
// tell Cesium where to find them via CESIUM_BASE_URL.
const cesiumSource = 'node_modules/cesium/Build/Cesium'
const cesiumBaseUrl = 'cesium'

export default defineConfig({
  // Relative base so the built site works from any subpath (GitHub Pages, S3, etc.)
  base: './',

  define: {
    // Injected at build time; read by src/main.js before the Viewer is constructed.
    // Trailing slash matters: Cesium joins this with 'Workers/...' directly.
    CESIUM_BASE_URL: JSON.stringify(`${cesiumBaseUrl}/`),
  },

  plugins: [viteStaticCopy({
    targets: [
      { src: `${cesiumSource}/Workers`, dest: cesiumBaseUrl },
      { src: `${cesiumSource}/ThirdParty`, dest: cesiumBaseUrl },
      { src: `${cesiumSource}/Assets`, dest: cesiumBaseUrl },
      { src: `${cesiumSource}/Widgets`, dest: cesiumBaseUrl },
    ],
  }), cloudflare()],

  server: {
    port: 5173,
    open: true,
  },

  build: {
    outDir: 'dist',
    // Cesium is a large library; the default 500 kB warning is pure noise here.
    chunkSizeWarningLimit: 4000,
  },
})