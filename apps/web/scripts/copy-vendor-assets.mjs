// Copies the PDF.js worker and the Tesseract.js worker, WebAssembly cores and English model
// into public/vendor so the browser loads them from this origin. No CDN is contacted at runtime.
// Run automatically before `next build` and `next dev`.
/* global console, process */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, '..');
const require = createRequire(join(webRoot, 'package.json'));

const pkgDir = (name, from) => {
  const req = from ? createRequire(join(from, 'package.json')) : require;
  return dirname(req.resolve(`${name}/package.json`));
};

const pdfjsDir = pkgDir('pdfjs-dist');
const tesseractDir = pkgDir('tesseract.js');
const coreDir = pkgDir('tesseract.js-core', tesseractDir);
const engDir = pkgDir('@tesseract.js-data/eng');

const copies = [
  [join(pdfjsDir, 'build', 'pdf.worker.min.mjs'), 'pdfjs/pdf.worker.min.mjs'],
  [join(tesseractDir, 'dist', 'worker.min.js'), 'tesseract/worker.min.js'],
  // LSTM-only cores (the engine runs OEM 1). With a directory corePath the worker loads
  // `<variant>.wasm.js` (WebAssembly embedded) and picks the variant by CPU features.
  ...['tesseract-core-lstm', 'tesseract-core-simd-lstm', 'tesseract-core-relaxedsimd-lstm'].map(
    (base) => [join(coreDir, `${base}.wasm.js`), `tesseract/${base}.wasm.js`],
  ),
  // The integer-quantized "best" English model (Apache-2.0), about 2.9 MB gzipped.
  [join(engDir, '4.0.0_best_int', 'eng.traineddata.gz'), 'tesseract/lang/eng.traineddata.gz'],
];

const outRoot = join(webRoot, 'public', 'vendor');
let total = 0;
for (const [src, rel] of copies) {
  if (!existsSync(src)) {
    console.error(`copy-vendor-assets: missing ${src}`);
    process.exit(1);
  }
  const dest = join(outRoot, rel);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  total += statSync(dest).size;
}
console.log(
  `copy-vendor-assets: ${copies.length} files, ${(total / 1024 / 1024).toFixed(1)} MB -> public/vendor`,
);
