/** 소스 네 개를 HTML 한 장으로 합친다: node web/build.mjs [나올 파일] */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const here = import.meta.dirname;
const read = (path) => readFileSync(join(here, path), 'utf8');
const plain = (code) => code.replace(/^import [\s\S]*?;\n/gm, '').replace(/^export (?=(const|let|function|async function) )/gm, '');

const script = ['../public/text.js', 'core.js', 'app.js'].map((f) => plain(read(f))).join('\n');
if (/<\/script/i.test(script)) throw new Error('스크립트 안에 닫는 script 태그가 있습니다');
new Function(script); // 이름이 겹치거나 문법이 틀리면 여기서 멈춘다
const page = read('page.html')
  .replace('/*STYLE*/', () => read('style.css').trim())
  .replace('/*SCRIPT*/', () => `(() => {\n'use strict';\n${script.trim()}\n})();`);

const out = resolve(process.argv[2] ?? join(here, 'dist/index.html'));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, page);
console.log(`${out} (${Math.round(Buffer.byteLength(page) / 1024)}KB)`);
