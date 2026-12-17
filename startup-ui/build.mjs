import {build} from 'esbuild';
import {compile} from 'tailwindcss';
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
await build({absWorkingDir:process.cwd(),entryPoints:['Startup.tsx'],outfile:'Startup.generated.mjs',jsx:'automatic',format:'esm',platform:'node'});
const {render}=await import('./Startup.generated.mjs');
const source=readFileSync('Startup.tsx','utf8');
const classes=Array.from(source.matchAll(/className="([^"]+)"/g),m=>m[1]).join(' ').split(/\s+/);
const css=await compile('@tailwind utilities;');
writeFileSync('../desktop/startup.css',css.build(classes));
writeFileSync('../desktop/index.html',render(readFileSync('shell.html','utf8')));

// Embed validated JSON as a local module to retain connect-src 'none'.
const tokens=JSON.parse(readFileSync('../desktop/core-tokens.json','utf8'));
writeFileSync('../desktop/core-tokens.js','export default '+JSON.stringify(tokens)+';\n');
