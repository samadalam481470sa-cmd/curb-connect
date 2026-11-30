import { defineConfig } from 'tsup';

// Vercel bundle only (Render runs src/main.ts with tsx). @fieldline/contracts ships TypeScript
// source, so it is bundled in; everything from node_modules stays external.
export default defineConfig({
  entry: { vercel: 'src/vercel.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  skipNodeModulesBundle: true,
  noExternal: [/^@fieldline\//],
});
