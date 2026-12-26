import { resolve } from 'path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { readFileSync } from 'node:fs'

const release = process.env.npm_lifecycle_event === 'build'
  ? JSON.parse(readFileSync('_archive/data/release/build.json', 'utf8')).release
  : { sequence: 0, version: 'dev' }
// أول إطار من السبلاش يستخدم شعار MocEmblem نفسه، دون نسخة ثانية منه
const bootSplash: Plugin = {
  name: 'boot-splash-emblem',
  transformIndexHtml(html) {
    if (!html.includes('<!--moc-emblem-->')) return html
    const svg = readFileSync('src/components/visual/MocEmblem.tsx', 'utf8').match(/<svg[\s\S]*<\/svg>/)?.[0]
    if (!svg) throw new Error('MocEmblem svg not found')
    return html.replace('<!--moc-emblem-->', svg.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace('className={className}', '').replace(/\s+/g, ' '))
  },
}
const releaseMarker: Plugin = {
  name: 'published-app-version',
  apply: 'build',
  transformIndexHtml() {
    return [{ tag: 'meta', attrs: { name: 'app-release', content: release.version }, injectTo: 'head' }]
  },
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(release) })
  },
}

// D286: البوابة تترجم هذه الأسماء إلى أصلها (ops/gateway). الاستبدال واحد في كل الملفات فتبقى الخصائص متطابقة بينها
const NAMES: [RegExp, string][] = [
  [/\brest\/v1/g, 'api/data'], [/\bauth\/v1/g, 'api/account'], [/\bstorage\/v1/g, 'api/files'],
  [/\bfunctions\/v1/g, 'api/run'], [/\brealtime\/v1/g, 'api/live'],
  [/vnd\.pgrst/g, 'vnd.api'], [/PGRST/g, 'API'],
  [/SUPABASE/g, 'APPDATA'], [/Supabase/g, 'Appdata'], [/supabase/g, 'appdata'],
  [/Postgrest/g, 'Appquery'], [/postgrest/g, 'appquery'], [/GoTrue/g, 'Appauth'], [/gotrue/g, 'appauth'],
]
const neutralNames: Plugin = {
  name: 'neutral-names',
  apply: 'build',
  enforce: 'post',
  renderChunk: code => ({ code: NAMES.reduce((text, [from, to]) => text.replace(from, to), code), map: null }),
}

// Follow static Rollup imports so hashed dependencies are ready with the cached HTML.
// Keep optional features (including the kiosk and face models) out of the login download.
const startupFiles = new Set<string>()
const startupGraph: Plugin = {
  name: 'attendance-startup-graph',
  apply: 'build',
  writeBundle(_, bundle) {
    startupFiles.clear()
    const collect = (file: string) => {
      if (startupFiles.has(file)) return
      const chunk = bundle[file]
      if (chunk?.type !== 'chunk') return
      startupFiles.add(file)
      chunk.imports.forEach(collect)
    }
    for (const name of ['main', 'GovernorateSelection', 'Login', 'GlobalElements', 'FloatingAudioPlayer']) {
      const entry = Object.values(bundle).find(chunk => chunk.type === 'chunk' && chunk.fileName.startsWith('assets/' + name + '-'))
      if (!entry) this.error('Missing startup entry: ' + name)
      collect(entry.fileName)
    }
  },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    startupGraph,
    releaseMarker,
    neutralNames,
    bootSplash,
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      manifest: false,
      injectManifest: {
        globPatterns: [
          'index.html',
          'error-handler.js',
          'manifest.json',
          'icon-192.png',
          'app-icon-192.png',
          'icon-512.png',
          'favicon.ico',
          'assets/*.js',
          'assets/*.css',
          'assets/*-arabic-*.woff2',
        ],
        globIgnores: [
          '**/speed-probe.bin',
          '**/vendor-pdf*',
          '**/vendor-excel*',
          '**/vendor-html2pdf*',
          '**/vendor-face-api*',
          '**/FiberSimulator*',
          '**/vendor-livekit*',
          '**/vendor-katex*',
          '**/KioskPage*',
          '**/kioskService*',
        ],
        manifestTransforms: [async entries => {
          const manifest = entries.filter(({ url }) => url === 'error-handler.js' || !url.endsWith('.js') || startupFiles.has(url))
          for (const file of startupFiles) {
            if (!manifest.some(({ url }) => url === file)) {
              throw new Error('Startup dependency excluded from precache: ' + file)
            }
          }
          return { manifest, warnings: [] }
        }],
        maximumFileSizeToCacheInBytes: 1500 * 1024,
      },
    }),
  ],
  // إزالة console.log و debugger من الإنتاج مع إبقاء console.error و console.warn
  esbuild: {
    pure: ['console.log', 'console.info', 'console.debug'],
    drop: ['debugger'],
    legalComments: 'none',
    treeShaking: true,
  },
  server: {
    proxy: {
      // وسيط Deezer API - لتجاوز CORS
      '/deezer-api': {
        target: 'https://api.deezer.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/deezer-api/, ''),
        secure: true,
      },
      // وسيط البحث في يوتيوب - لتسهيل الاكتشاف التلقائي
      '/youtube-search': {
        target: 'https://www.youtube.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/youtube-search/, ''),
        secure: true,
      },
    },
  },
  define: {
    // تعريف رقم النسخة ليكون متاحاً في التطبيق
    __APP_VERSION__: JSON.stringify(release.version),
  },
  build: {
    // ===== تسريع زمن البناء وتفادي Transpilation الزائد =====
    target: 'esnext',
    reportCompressedSize: false, // يوفر 10-20 ثانية من حساب الـ gzip لكل ملف وأصل
    sourcemap: false,
    minify: 'esbuild',
    cssCodeSplit: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        kiosk: resolve(__dirname, 'kiosk/index.html'),
      },
      output: {
        sourcemap: false,
        manualChunks: {
          // Vite also needs this helper before any lazy import. Do not pull html2pdf into main.
          'vendor-preload': ['\0vite/preload-helper.js'],
          // فصل المكتبات الأساسية
          'vendor-react': ['react', 'react-dom'],
          'vendor-framer': ['framer-motion'],
          'vendor-data': ['@supabase/supabase-js'],
          'vendor-query': ['@tanstack/react-query'],
          'vendor-icons': ['lucide-react'],
          'vendor-utils': ['localforage', 'react-hot-toast', 'date-fns'],
          'vendor-pdf': ['pdf-lib', '@pdf-lib/fontkit'],
          'vendor-html2pdf': ['html2pdf.js', 'html2canvas', 'jspdf'],
          'vendor-excel': ['exceljs'],
          'vendor-katex': ['katex', 'react-katex'],
          'vendor-face-api': ['@vladmandic/face-api'],
          'vendor-livekit': ['livekit-client', '@livekit/components-react'],
        }
      }
    },
    chunkSizeWarningLimit: 2500,
  }
})
