import { build } from 'esbuild';
import dotenv from 'dotenv';

// Firebase web config is read from .env at build time, so users of the package can sign in
const env = dotenv.config({ quiet: true }).parsed ?? {};
const keys = ['FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_PROJECT_ID', 'FIREBASE_APP_ID'];
const missing = keys.filter(key => !env[key]);
if (missing.length) throw new Error(`Add these to .env before building: ${missing.join(', ')}`);

await build({
  entryPoints: ['src/index.tsx'],
  outfile: 'dist/cli.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  jsx: 'automatic',
  banner: { js: ['#!/usr/bin/env node', ...keys.map(key => `process.env.${key} ??= ${JSON.stringify(env[key])};`)].join('\n') },
});
