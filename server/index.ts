// Production server: chat API, LINE/Discord webhooks and the built site, in one process.
//   npm run build:server && ADMIN_PASSWORD=... ANTHROPIC_API_KEY=... npm run server
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { createApp } from './app.ts';
import { claudeAvailable } from './claude.ts';

const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'dist');
const env = process.env;
if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 8) {
  console.error('Set ADMIN_PASSWORD (8+ characters) before starting the server.');
  process.exit(1);
}

const app = createApp({
  dataDir: env.DATA_DIR ?? join(root, 'data'),
  adminPassword: env.ADMIN_PASSWORD,
  secret: env.TOKEN_SECRET,
  mode: (env.BOT_MODE as 'auto' | 'claude' | 'local' | undefined) ?? 'auto',
  line: env.LINE_CHANNEL_SECRET && env.LINE_ACCESS_TOKEN ? { channelSecret: env.LINE_CHANNEL_SECRET, accessToken: env.LINE_ACCESS_TOKEN } : undefined,
  discord: env.DISCORD_PUBLIC_KEY ? { publicKey: env.DISCORD_PUBLIC_KEY } : undefined,
  corsOrigin: env.CORS_ORIGIN,
  trustProxy: env.TRUST_PROXY === '1',
});

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

const port = Number(env.PORT ?? 8788);
/** A file inside dist/ for this URL path, or null. Never a file outside it. */
function fileFor(urlPath: string): string | null {
  let path: string;
  try {
    path = normalize(decodeURIComponent(urlPath)).replace(/^([/\\])+/, '');
  } catch {
    return null; // malformed %-encoding
  }
  const file = join(dist, path);
  return file.startsWith(dist + sep) && existsSync(file) && !statSync(file).isDirectory() ? file : null;
}

createServer(async (req, res) => {
  // No X-Frame-Options here: the chat widget is meant to be framed by the shop's own website.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  try {
    if (await app.handle(req, res)) return;
    const file = fileFor(new URL(req.url ?? '/', 'http://x').pathname) ?? join(dist, 'index.html');
    if (!existsSync(file)) return void res.writeHead(503, { 'Content-Type': 'text/plain' }).end('Run "npm run build:server" first.');
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file)
      .on('error', () => res.end())
      .pipe(res);
  } catch (e) {
    // One bad request must never take the whole bot down.
    console.error(e);
    if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad request.');
  }
}).listen(port, () => {
  console.log(`Fern support bot on http://localhost:${port}  (answers: ${env.BOT_MODE === 'local' || !claudeAvailable() ? 'built-in engine' : 'Claude'})`);
});
process.on('SIGINT', () => {
  app.flush();
  process.exit(0);
});
