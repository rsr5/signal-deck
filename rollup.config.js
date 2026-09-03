import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import terser from '@rollup/plugin-terser';
import replace from '@rollup/plugin-replace';
import serve from 'rollup-plugin-serve';
import { copyFileSync, mkdirSync, readFileSync } from 'fs';
import { createHash } from 'crypto';

const dev = process.env.ROLLUP_WATCH === 'true';

// Copy WASM file to dist so it can be loaded at runtime.
// wasm-pack outputs to crates/shell-engine/pkg/ — sync it to both
// the root pkg/ (for TS imports) and dist/ (for runtime loading).
function copyWasm() {
  return {
    name: 'copy-wasm',
    buildStart() {
      mkdirSync('dist', { recursive: true });
          // wasm-pack outputs to root pkg/ (--out-dir ../../pkg from crate dir).
      // Just copy the WASM binary to dist/ for runtime loading.
      copyFileSync(
        'pkg/signal_deck_engine_bg.wasm',
        'dist/signal_deck_engine_bg.wasm',
      );
    },
  };
}

// Compute a short content hash of the WASM binary for cache-busting.
function wasmHash() {
  try {
    const buf = readFileSync('pkg/signal_deck_engine_bg.wasm');
    return createHash('md5').update(buf).digest('hex').slice(0, 8);
  } catch (_) {
    return Date.now().toString(36);
  }
}

export default {
  input: 'src/signal-deck.ts',
  output: {
    file: 'dist/signal-deck.js',
    format: 'es',
    sourcemap: dev,
  },
  plugins: [
    copyWasm(),
    replace({
      'process.env.NODE_ENV': JSON.stringify('production'),
      '__BUILD_HASH__': JSON.stringify(wasmHash()),
      preventAssignment: true,
    }),
    resolve(),
    commonjs(),
    typescript(),
    !dev && terser(),
    dev &&
      serve({
        contentBase: 'dist',
        port: 5050,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0',
        },
      }),
  ].filter(Boolean),
};
