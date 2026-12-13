import { defineConfig } from 'vite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

export default defineConfig({
  plugins: [{
    name: 'finance-compressed-assets',
    apply: 'build',
    async writeBundle({dir}, bundle) {
      if (!dir) return;
      const assets = Object.keys(bundle).filter(name => /^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(name));
      const destination = resolve(dir, '.brotli');
      await mkdir(resolve(destination, 'assets'), { recursive: true });
      await Promise.all(assets.map(async name => {
        const contents = await readFile(resolve(dir, name));
        if (contents.length < 4096) return;
        const compressed = brotliCompressSync(contents, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT },
        });
        await writeFile(resolve(destination, name), compressed);
      }));
    },
  }],
  server: {
    port: 5174,
    proxy: { '/api': { target: 'http://127.0.0.1:3100', changeOrigin: true } },
  },
  build: {
    outDir: 'dist', emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return 'react-runtime';
        },
      },
    },
  },
});
