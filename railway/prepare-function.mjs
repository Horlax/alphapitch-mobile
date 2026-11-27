import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const [input, output] = process.argv.slice(2);
if (process.argv.length !== 4 || !input || !output || input === output) {
  throw new Error('Usage: node railway/prepare-function.mjs <deployed-function.ts> <output.ts>');
}

const backend = await readFile(input, 'utf8');
const module = await readFile(new URL('./push-alerts.ts', import.meta.url), 'utf8');
const entry = '  if (path === pushPath) return pushAlerts.handle(req);';
const integration = 'async function integration(req:Request,path:string):Promise<Response|null>{';
const scanner = 'async function scanAlerts(){';
const scheduler = 'setInterval(pollTelegram,15000);setInterval(scanAlerts,300000);';
for (const marker of [integration, scanner, scheduler]) {
  if (backend.split(marker).length !== 2 || backend.includes(entry)) {
    throw new Error('The deployed Railway function has changed. Review integration points before updating it.');
  }
}

const pushModule = module
  .replace(/^export function createPushAlerts/m, 'function createPushAlerts')
  .replace(/^export \{ pushPath \};\s*$/m, '');
const configured = backend
  .replace(integration, integration + '\n' + entry)
  .replace(scanner, scanner + 'void pushAlerts.scan();')
  .replace(scheduler, `const pushAlerts = createPushAlerts({
  env,
  auth,
  loadFeed: () => appServer.fetch(new Request('http://localhost/api/feed')),
  excludedProject,
  contactPaths,
  sectorOf,
});
${scheduler}`);

const source = pushModule + '\n' + configured;
const plainCommandSize = './run.sh '.length + Buffer.from(source).toString('base64').length;
const maxCommandSize = 120_000;
let deploymentSource = source;
if (plainCommandSize > maxCommandSize) {
  const gzip = gzipSync(source, { level: 9 }).toString('base64');
  deploymentSource = `// AlphaPitch Railway source compressed to fit the runtime's argument limit.
const compressed = Buffer.from('${gzip}', 'base64');
const runtimeSource = new URL('./alphapitch-runtime.ts', import.meta.url);
await Bun.write(runtimeSource, Bun.gunzipSync(compressed));
await import(runtimeSource.href);
`;
}
if (Buffer.from(deploymentSource).toString('base64').length + './run.sh '.length > maxCommandSize) {
  throw new Error('The Railway start command exceeds the supported size.');
}
await writeFile(output, deploymentSource, { mode: 0o600 });
