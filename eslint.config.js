import js from '@eslint/js'
import globals from 'globals'

// Flat config (ESLint 9). Keep it lean: this is a small front-end toolkit, not a
// framework. The recommended rule set plus browser/node globals catches the
// mistakes that actually happen here (typos, unused vars, undefined names)
// without drowning a portfolio repo in style bikeshedding.
export default [
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
        // Injected by vite.config.js `define` at build time.
        CESIUM_BASE_URL: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-console': 'off',
    },
  },
  {
    // Node tooling scripts (demo recorder, headless browser driver): full Node env.
    files: ['test/**/*.js', 'scripts/**/*.{js,mjs}'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
]
