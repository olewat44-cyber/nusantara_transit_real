import js from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import boundaries from 'eslint-plugin-boundaries';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';

const ENGINE_FORBIDDEN_PACKAGES = [
  'react',
  'react-dom',
  'react/*',
  'react-dom/*',
  'zustand',
  'zustand/*',
  'maplibre-gl',
  'pmtiles',
  'three',
  'three/*',
  'idb',
];

const ENGINE_FORBIDDEN_LAYERS = [
  '**/app/**',
  '**/ui/**',
  '**/render/**',
  '**/worker/**',
  '**/storage/**',
  '**/store/**',
];

export default [
  {
    ignores: ['dist/**', 'node_modules/**', 'public/**', 'workers-build/**', 'coverage/**'],
  },
  js.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
      globals: {
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        localStorage: 'readonly',
        indexedDB: 'readonly',
        crypto: 'readonly',
        performance: 'readonly',
        fetch: 'readonly',
        Worker: 'readonly',
        Blob: 'readonly',
        Response: 'readonly',
        Request: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        CompressionStream: 'readonly',
        DecompressionStream: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        console: 'readonly',
        HTMLElement: 'readonly',
        HTMLInputElement: 'readonly',
        HTMLDivElement: 'readonly',
        HTMLCanvasElement: 'readonly',
        KeyboardEvent: 'readonly',
        MessageEvent: 'readonly',
        Event: 'readonly',
        EventTarget: 'readonly',
        structuredClone: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        ResizeObserver: 'readonly',
        WebGL2RenderingContext: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
      'react-hooks': reactHooks,
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/no-floating-promises': 'off',
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-undef': 'off',
      ...prettier.rules,
    },
  },
  // ━━━━━━━━━━━━━━━━ Batas modul (eslint-plugin-boundaries) ━━━━━━━━━━━━━━━━
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { boundaries },
    settings: {
      'boundaries/include': ['src/**/*.{ts,tsx}'],
      'boundaries/elements': [
        { type: 'engine', pattern: 'src/engine/**', partialMatch: false },
        { type: 'render', pattern: 'src/render/**', partialMatch: false },
        { type: 'ui', pattern: 'src/ui/**', partialMatch: false },
        { type: 'worker', pattern: 'src/worker/**', partialMatch: false },
        { type: 'storage', pattern: 'src/storage/**', partialMatch: false },
        { type: 'store', pattern: 'src/store/**', partialMatch: false },
        { type: 'app', pattern: 'src/app/**', partialMatch: false },
      ],
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          policies: [
            {
              from: { element: { type: 'engine' } },
              allow: [{ to: { element: { type: 'engine' } } }],
            },
            {
              from: { element: { type: 'render' } },
              allow: [{ to: { element: { type: ['render', 'engine'] } } }],
            },
            {
              from: { element: { type: 'ui' } },
              allow: [{ to: { element: { type: ['ui', 'engine'] } } }],
            },
            {
              from: { element: { type: 'worker' } },
              allow: [{ to: { element: { type: ['worker', 'engine'] } } }],
            },
            {
              from: { element: { type: 'storage' } },
              allow: [{ to: { element: { type: ['storage', 'engine'] } } }],
            },
            {
              from: { element: { type: 'store' } },
              allow: [{ to: { element: { type: ['store', 'engine', 'worker'] } } }],
            },
            {
              from: { element: { type: 'app' } },
              allow: [
                {
                  to: {
                    element: { type: ['app', 'engine', 'worker', 'render', 'storage', 'store', 'ui'] },
                  },
                },
              ],
            },
          ],
        },
      ],
      'boundaries/no-unknown-files': 'off',
      'boundaries/no-unknown-dependencies': 'off',
      'boundaries/no-private': 'off',
    },
  },
  // ━━━━━━━━━━━━━━━━ engine/** : simulasi murni ━━━━━━━━━━━━━━━━
  {
    files: ['src/engine/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [...ENGINE_FORBIDDEN_PACKAGES, ...ENGINE_FORBIDDEN_LAYERS],
              message:
                'engine/** adalah simulasi murni: DILARANG mengimpor DOM/UI/framework/paket terlarang.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'engine/** tidak boleh menyentuh DOM.' },
        { name: 'document', message: 'engine/** tidak boleh menyentuh DOM.' },
        { name: 'localStorage', message: 'engine/** tidak boleh menyentuh localStorage.' },
        { name: 'indexedDB', message: 'engine/** tidak boleh menyentuh IndexedDB.' },
        { name: 'fetch', message: 'engine/** tidak boleh melakukan I/O.' },
        { name: 'crypto', message: 'engine/** tidak boleh memakai Web Crypto.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Gunakan PRNG ber-seed di state.rng.' },
        { object: 'Date', property: 'now', message: 'Waktu hanya dari state.time.totalTick.' },
        { object: 'performance', property: 'now', message: 'Waktu hanya dari state.time.totalTick.' },
      ],
    },
  },
  {
    files: ['src/engine/balance.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['*'], message: 'balance.ts tidak boleh mengimpor modul lain.' }] },
      ],
    },
  },
  {
    files: ['src/engine/types.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'VariableDeclaration, FunctionDeclaration, ClassDeclaration',
          message: 'types.ts hanya boleh berisi tipe/interface, tanpa logika runtime.',
        },
      ],
    },
  },
  // ━━━━━━━━━━━━━━━━ render/** ━━━━━━━━━━━━━━━━
  {
    files: ['src/render/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/engine/**',
                '!**/engine/types',
                '!**/engine/snapshot',
                'react',
                'react-dom',
                'zustand',
                '**/ui/**',
                '**/app/**',
                '**/worker/**',
                '**/storage/**',
                '**/store/**',
              ],
              message:
                'render/** hanya boleh mengimpor TIPE dari engine/types.ts dan engine/snapshot.ts.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ImportDeclaration[importKind!="type"][source.value=/engine\\/(types|snapshot)$/]',
          message: 'render/** hanya boleh mengimpor tipe dari engine/types.ts & snapshot.ts.',
        },
      ],
    },
  },
  // ━━━━━━━━━━━━━━━━ ui/** ━━━━━━━━━━━━━━━━
  {
    files: ['src/ui/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/engine/**',
                '!**/engine/balance',
                '!**/engine/types',
                '**/render/**',
                '**/worker/**',
                '**/storage/**',
                '**/store/**',
                '**/app/**',
                'maplibre-gl',
                'pmtiles',
                'three',
                'three/*',
                'idb',
                'zustand',
              ],
              message:
                'ui/** tidak boleh mengimpor render/worker/storage/store; engine hanya balance (label) & types.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportDeclaration[importKind!="type"][source.value=/engine\\/types$/]',
          message: 'ui/** hanya boleh mengimpor TIPE dari engine/types.ts.',
        },
      ],
    },
  },
  // ━━━━━━━━━━━━━━━━ tests/** ━━━━━━━━━━━━━━━━
  {
    files: ['tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Tes harus deterministik.' },
      ],
    },
  },
];
