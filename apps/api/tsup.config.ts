import { defineConfig } from 'tsup';

// Production bundle. Workspace packages (@fieldline/*) ship as TypeScript source, so they are
// bundled in; everything resolved from node_modules stays external and is installed with
// `npm ci --omit=dev --workspace @fieldline/api` on the target. See docs/adr/0001.
export default defineConfig({
  entry: {
    main: 'src/main.ts',
    worker: 'src/worker.ts',
    // Vercel function entry (api/index.mjs re-exports it).
    vercel: 'src/vercel.ts',
    migrate: 'src/db/migrate.ts',
    seed: 'src/db/seed.ts',
    // AutoCAD DWG conversion runs in its own thread (services/plan-dwg.ts loads ./dwg-worker.js).
    'dwg-worker': 'src/services/dwg-worker.ts',
  },
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: true,
  skipNodeModulesBundle: true,
  noExternal: [/^@fieldline\//],
});
