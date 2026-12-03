import { defineConfig } from 'tsup';
import { copyFile, mkdir } from 'node:fs/promises';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'], // ESM only: the base64-inlined WASM costs ~9.3 MB per extra format
  // Declarations come from `pnpm build:dts` (plain tsc --emitDeclarationOnly), which
  // `pnpm build` chains after this: tsup's own dts build fails on this source, and tsc
  // handles it without complaint.
  dts: false,
  // MUST stay true. src/loader.ts reaches the base64 kernel through a dynamic
  // import so it lands in its own lazy chunk, only fetched when the .wasm file
  // could not be used. With splitting off esbuild inlines that import straight
  // back into index.js behind a lazy __esm initializer — the evaluation is
  // deferred but the 7.8 MB of bytes are not, and the file path saves published
  // consumers nothing.
  splitting: true,
  sourcemap: false, // each map embedded the 9.25 MB base64 blob twice over
  clean: true,
  // dist/index.js resolves `new URL('./wasm/meshup_bg.wasm', import.meta.url)`
  // relative to dist/, so the binary has to sit there too. esbuild does not
  // rewrite that expression, and consumer bundlers resolve it at BUILD time —
  // a missing file is their build error, not a runtime fallback.
  // meshup.d.ts: the declarations tsc writes to dist/ import './wasm/meshup.js' for the
  // kernel's types, which resolve to it. LICENSE: the csgrs MIT notice travels with the
  // binary built from csgrs.
  onSuccess: async () =>
  {
    await mkdir('dist/wasm', { recursive: true });
    await Promise.all(['meshup_bg.wasm', 'meshup.d.ts', 'LICENSE']
      .map((f) => copyFile(`src/wasm/${f}`, `dist/wasm/${f}`)));
  },
});
