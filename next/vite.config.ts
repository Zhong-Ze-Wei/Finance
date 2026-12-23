import { defineConfig } from 'vite';
import { Resvg } from '@resvg/resvg-js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

// Keep a single, reviewable SVG source for browser and home-screen icons.
const iconSizes=[180,192,512];
async function appIcon(width:number) {
  const source=await readFile(resolve('public/holdings.svg'));
  return new Resvg(source,{fitTo:{mode:'width',value:width},font:{loadSystemFonts:false}}).render().asPng();
}

export default defineConfig({
  plugins: [{
    name:'finance-app-icons',
    configureServer(server) {
      server.middlewares.use((req,res,next)=>{
        const width=iconSizes.find(n=>req.url?.split('?')[0]==='/holdings-'+n+'.png');
        if(!width)return next();
        void appIcon(width).then(bytes=>{
          res.setHeader('Content-Type','image/png');
          res.end(bytes);
        }).catch(next);
      });
    },
    async generateBundle() {
      for(const width of iconSizes)
        this.emitFile({type:'asset',fileName:'holdings-'+width+'.png',source:await appIcon(width)});
    },
  }, {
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
