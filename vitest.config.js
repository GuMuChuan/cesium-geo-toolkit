import { defineConfig } from 'vitest/config'

// The geodesy suite is pure Node math with no Viewer/Scene and no browser APIs,
// so it needs none of the app's build plugins. Keeping a dedicated Vitest config
// (which Vitest prefers over vite.config.js) means the Cloudflare/Cesium-copy
// plugins never load during `npm test` — they have nothing to do with unit-testing
// the geodesy functions and the Cloudflare dev-server plugin throws under Vitest.
export default defineConfig({
  test: {
    include: ['test/**/*.test.js'],
    environment: 'node',
  },
})
