import { mkdir, readFile, writeFile } from 'node:fs/promises';

const names = ['index.html', 'training.html', 'style.css', 'app.js'];
const here = path => new URL(path, import.meta.url);
const assets = await Promise.all(names.map(name => readFile(here('web/' + name), 'utf8')));
const worker = (await Promise.all(['phone.js', 'worker.js'].map(name => readFile(here(name), 'utf8')))).join('\n');
await mkdir(here('dist/server'), { recursive: true });
await writeFile(here('dist/server/index.js'), 'const assets = ' + JSON.stringify(Object.fromEntries(names.map((name, i) => [name, assets[i]]))) + ';\n' + worker);
