import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

for (const { scope, entry, assets } of [
  { scope: 'react-spa', entry: 'app.jsx', assets: ['index.html'] },
  { scope: 'three-js', entry: 'app.js', assets: ['index.html', 'model.json', 'texture.png'] },
]) {
  const source = 'examples/' + scope;
  const output = source + '/dist';
  await mkdir(output, { recursive: true });
  await build({
    entryPoints: [source + '/' + entry], outfile: output + '/app.js',
    bundle: true, format: 'esm', minify: true, target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  await Promise.all(assets.map(asset => copyFile(source + '/' + asset, output + '/' + asset)));
  console.log(output);
}
