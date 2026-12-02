import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    // Only non-secret MAIN_VITE_* values may be inlined at build time.
    // Secrets (CURSOR_, GITHUB_, RAG_, OPENROUTER_) are read from process.env at
    // runtime — see src/main/runtime-env.ts.
    envPrefix: ['MAIN_VITE_'],
    build: {
      rollupOptions: {
        external: [
          '@maliant-technologies/node-system-audio',
          '@kutalia/whisper-node-addon'
        ]
      }
    }
  },
  preload: {
    build: {
      // Windows run with sandbox: true, where a preload can only require 'electron' and a
      // few Node builtins — so third-party preload deps must be bundled in, not required.
      externalizeDeps: { exclude: ['@electron-toolkit/preload'] }
    }
  },
  renderer: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          overlay: resolve('src/renderer/overlay.html'),
          jarvis: resolve('src/renderer/jarvis.html'),
          chip: resolve('src/renderer/chip.html'),
          meeting: resolve('src/renderer/meeting.html')
        }
      }
    },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
