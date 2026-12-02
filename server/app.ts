// HTTP server: the website chat (streamed), LINE and Discord webhooks, and the staff API.
// Node built-ins only, plus the Anthropic SDK for live mode.
import { createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { FaqIndex, newState, reply as localReply, type BotReply } from '../src/lib/engine.ts';
import { DEFAULT_KB, type KnowledgeBase } from '../src/lib/kb.ts';
import { validateKb, type Channel, type Conversation } from '../src/lib/log.ts';
import { EMAIL_RE, ORDER_NUMBER_RE } from '../src/lib/tools.ts';
import { claudeAvailable, claudeReply, type ChatTurn } from './claude.ts';

export interface AppOptions {
  dataDir: string;
  adminPassword: string;
  secret?: string;
  /** 'auto' uses Claude when credentials are present, otherwise the demo engine. */
  mode?: 'auto' | 'claude' | 'local';
  line?: { channelSecret: string; accessToken: string };
  discord?: { publicKey: string };
  corsOrigin?: string;
  /** Running behind a hosting proxy or load balancer: read the visitor's address from X-Forwarded-For. */
  trustProxy?: boolean;
  fetch?: typeof fetch;
  /** Replaces the live Claude call (tests). */
  ai?: (kb: KnowledgeBase, history: ChatTurn[], onDelta: (t: string) => void, signal?: AbortSignal) => Promise<BotReply>;
  /** How long a customer waits for the AI before the built-in engine answers instead. */
  aiTimeoutMs?: number;
  now?: () => Date;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_MESSAGE = 1000;
const MAX_CONVERSATIONS = 5000;

export function createApp(opts: AppOptions) {
  const now = opts.now ?? (() => new Date());
  const doFetch = opts.fetch ?? fetch;
  const secret = opts.secret || randomBytes(32).toString('hex');
  const useClaude = opts.mode === 'claude' || (opts.mode !== 'local' && (!!opts.ai || claudeAvailable()));
  const ai = opts.ai ?? ((kb: KnowledgeBase, h: ChatTurn[], d: (t: string) => void, signal?: AbortSignal) => claudeReply(kb, h, d, undefined, signal));
  const aiTimeoutMs = opts.aiTimeoutMs ?? 25_000;
  /** The last time the AI failed (bad key, no credit, timeout), for the staff dashboard. Cleared by the next success. */
  let aiError: { at: string; message: string } | null = null;

  // ---------- storage: two JSON files, written atomically enough for a small shop
  mkdirSync(opts.dataDir, { recursive: true });
  const kbFile = join(opts.dataDir, 'kb.json');
  const convFile = join(opts.dataDir, 'conversations.json');
  let kb: KnowledgeBase = existsSync(kbFile) ? (JSON.parse(readFileSync(kbFile, 'utf8')) as KnowledgeBase) : DEFAULT_KB;
  let index = new FaqIndex(kb.faqs);
  // Oldest first, so the first key is always the one to drop when the limit is reached.
  const convs = new Map<string, Conversation>(
    existsSync(convFile) ? (JSON.parse(readFileSync(convFile, 'utf8')) as Conversation[]).sort((a, b) => (a.started < b.started ? -1 : 1)).map((c) => [c.id, c]) : [],
  );
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const saveConvs = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      // Keep the newest 5,000 conversations.
      const list = [...convs.values()].sort((a, b) => (a.updated < b.updated ? 1 : -1)).slice(0, MAX_CONVERSATIONS);
      writeFileSync(convFile, JSON.stringify(list));
    }, 200);
  };

  /** One customer message in, one bot reply out, recorded in the conversation log. */
  async function respond(id: string, channel: Channel, text: string, onDelta: (t: string) => void, stream = false): Promise<BotReply> {
    const at = now().toISOString();
    let conv = convs.get(id);
    if (!conv) {
      // Memory stays bounded however many visitors (or scripts) open chats: drop the oldest.
      if (convs.size >= MAX_CONVERSATIONS) convs.delete(convs.keys().next().value!);
      conv = { id, channel, started: at, updated: at, messages: [], handoff: false, state: newState() };
      convs.set(id, conv);
    }
    conv.messages.push({ role: 'user', text, at });
    let out: BotReply;
    if (useClaude) {
      const abort = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let streamed = false;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            abort.abort();
            reject(new Error(`no answer within ${aiTimeoutMs / 1000} s`));
          }, aiTimeoutMs);
        });
        const call = ai(kb, conv.messages.map((m) => ({ role: m.role, text: m.text })), (t) => {
          if (abort.signal.aborted) return;
          streamed = true;
          onDelta(t);
        }, abort.signal);
        call.catch(() => {}); // after a timeout its late failure has nobody to report to
        out = await Promise.race([call, timeout]);
        aiError = null;
      } catch (e) {
        // If the AI service is down, slow, out of credit or the key is wrong, the customer still gets
        // an answer from the built-in engine, and staff see why on the dashboard.
        const message = e instanceof Error ? e.message : String(e);
        console.error('Claude unavailable, using the built-in engine:', message);
        aiError = { at: now().toISOString(), message };
        out = localTurn(conv, text);
        onDelta((streamed ? '\n\n' : '') + out.text);
      } finally {
        clearTimeout(timer);
      }
    } else {
      out = localTurn(conv, text);
      if (stream) {
        for (const chunk of out.text.match(/\S+\s*/g) ?? []) {
          onDelta(chunk);
          await sleep(18);
        }
      } else onDelta(out.text);
    }
    conv.messages.push({ role: 'bot', text: out.text, at: now().toISOString(), intent: out.intent, sources: out.sources });
    conv.handoff ||= !!out.handoff;
    conv.updated = now().toISOString();
    saveConvs();
    return out;
  }

  function localTurn(conv: Conversation, text: string): BotReply {
    const r = localReply(kb, conv.state ?? newState(), text, index);
    conv.state = r.state;
    return r.reply;
  }

  // ---------- auth and limits
  const sign = (s: string) => createHmac('sha256', secret).update(s).digest('base64url');
  const tokenOk = (h?: string) => {
    const m = /^Bearer (\d+)\.([\w-]+)$/.exec(h ?? '');
    if (!m) return false;
    const a = Buffer.from(sign(m[1]));
    const b = Buffer.from(m[2]);
    return a.length === b.length && timingSafeEqual(a, b) && Number(m[1]) > now().getTime();
  };
  const hits = new Map<string, { n: number; reset: number }>();
  const throttle = (key: string, limit: number) => {
    const t = now().getTime();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < t) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.reset < t) hits.set(key, { n: 1, reset: t + 60_000 });
    else if (++h.n > limit) throw new HttpError(429, 'Too many messages. Please wait a minute.');
  };

  async function rawBody(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > 512_000) throw new HttpError(413, 'Request too large.');
      chunks.push(c as Buffer);
    }
    return Buffer.concat(chunks);
  }
  const json = (raw: Buffer): Record<string, unknown> => {
    try {
      const v = JSON.parse(raw.toString('utf8') || '{}');
      if (v && typeof v === 'object') return v as Record<string, unknown>;
    } catch {
      /* fall through */
    }
    throw new HttpError(400, 'Body must be JSON.');
  };
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  // ---------- LINE: verify the signature, answer with the reply API
  async function line(req: IncomingMessage, res: ServerResponse) {
    if (!opts.line) throw new HttpError(404, 'LINE is not configured.');
    const raw = await rawBody(req);
    const expected = createHmac('sha256', opts.line.channelSecret).update(raw).digest();
    const given = Buffer.from(String(req.headers['x-line-signature'] ?? ''), 'base64');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new HttpError(401, 'Bad signature.');
    send(res, 200, {}); // LINE wants a quick 200; replies go out through the API below
    const events = (json(raw).events as { type: string; replyToken: string; source?: { type?: string; userId?: string }; message?: { type: string; text?: string } }[]) ?? [];
    for (const ev of events) {
      if (ev.type !== 'message' || ev.message?.type !== 'text' || !ev.message.text) continue;
      // In a group chat everyone would see the order details: order questions go to a 1:1 chat.
      const group = ev.source?.type === 'group' || ev.source?.type === 'room';
      const out: Pick<BotReply, 'text' | 'suggestions'> =
        group && (EMAIL_RE.test(ev.message.text) || ORDER_NUMBER_RE.test(ev.message.text) || /\border\b/i.test(ev.message.text))
          ? { text: 'To keep your order details private, please send me a direct message (1:1 chat) and I’ll check it there.', suggestions: [] }
          : await respond(`line:${ev.source?.userId ?? 'anon'}`, 'line', ev.message.text.slice(0, MAX_MESSAGE), () => {});
      await doFetch('https://api.line.me/v2/bot/message/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.line.accessToken}` },
        body: JSON.stringify({
          replyToken: ev.replyToken,
          messages: [
            {
              type: 'text',
              text: out.text.slice(0, 5000),
              ...(out.suggestions.length
                ? { quickReply: { items: out.suggestions.slice(0, 13).map((s) => ({ type: 'action', action: { type: 'message', label: s.slice(0, 20), text: s } })) } }
                : {}),
            },
          ],
        }),
      }).catch((e) => console.error('LINE reply failed:', e));
    }
  }

  // ---------- Discord: interactions endpoint for the /ask slash command
  const discordKey = opts.discord ? createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(opts.discord.publicKey, 'hex')]), format: 'der', type: 'spki' }) : null;
  async function discord(req: IncomingMessage, res: ServerResponse) {
    if (!discordKey) throw new HttpError(404, 'Discord is not configured.');
    const raw = await rawBody(req);
    const sig = String(req.headers['x-signature-ed25519'] ?? '');
    const ts = String(req.headers['x-signature-timestamp'] ?? '');
    let ok = false;
    try {
      ok = /^[0-9a-f]{128}$/i.test(sig) && verify(null, Buffer.concat([Buffer.from(ts), raw]), discordKey, Buffer.from(sig, 'hex'));
    } catch {
      ok = false;
    }
    if (!ok) throw new HttpError(401, 'Bad signature.');
    const body = json(raw) as { type: number; token: string; application_id: string; data?: { name: string; options?: { name: string; value: string }[] }; member?: { user: { id: string } }; user?: { id: string } };
    if (body.type === 1) return send(res, 200, { type: 1 }); // PING
    if (body.type === 2 && body.data?.name === 'ask') {
      const question = String(body.data.options?.find((o) => o.name === 'question')?.value ?? '').slice(0, MAX_MESSAGE);
      // "Thinking…", then edit the message when the answer is ready. Flag 64 makes both visible only
      // to the person who asked: an order lookup must not show their email and tracking to the channel.
      send(res, 200, { type: 5, data: { flags: 64 } });
      const userId = body.member?.user.id ?? body.user?.id ?? 'anon';
      const out = await respond(`discord:${userId}`, 'discord', question, () => {});
      await doFetch(`https://discord.com/api/v10/webhooks/${body.application_id}/${body.token}/messages/@original`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `> ${question}\n${out.text}`.slice(0, 2000), allowed_mentions: { parse: [] } }),
      }).catch((e) => console.error('Discord reply failed:', e));
      return;
    }
    send(res, 200, { type: 4, data: { content: 'Unknown command.', flags: 64 } });
  }

  async function route(req: IncomingMessage, res: ServerResponse, url: URL) {
    const p = url.pathname;
    const m = req.method ?? 'GET';
    // Behind a hosting proxy every request arrives from the proxy; the visitor is the last address it added.
    const ip = (opts.trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim()) || req.socket.remoteAddress || '?';

    if (m === 'POST' && p === '/webhooks/line') return line(req, res);
    if (m === 'POST' && p === '/webhooks/discord') return discord(req, res);
    if (m === 'GET' && p === '/api/config') {
      return send(res, 200, { mode: useClaude ? 'claude' : 'local', store: kb.store, channels: { line: !!opts.line, discord: !!opts.discord } });
    }
    if (m === 'POST' && p === '/api/chat') {
      throttle('chat:' + ip, 30);
      const b = json(await rawBody(req));
      const text = String(b.message ?? '').trim().slice(0, MAX_MESSAGE);
      if (!text) throw new HttpError(400, 'Empty message.');
      const id = typeof b.conversationId === 'string' && /^web-[\w-]{6,40}$/.test(b.conversationId) ? b.conversationId : `web-${randomBytes(8).toString('hex')}`;
      // Server-sent events: the reply streams in word by word.
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      const event = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
      event({ type: 'start', conversationId: id });
      const out = await respond(id, 'web', text, (t) => event({ type: 'delta', text: t }), true);
      event({ type: 'done', reply: out });
      res.end();
      return;
    }
    if (m === 'POST' && p === '/api/rate') {
      const b = json(await rawBody(req));
      const c = convs.get(String(b.conversationId));
      if (c && (b.rating === 'up' || b.rating === 'down')) {
        c.rating = b.rating;
        saveConvs();
      }
      return send(res, 200, {});
    }
    if (m === 'POST' && p === '/api/admin/login') {
      throttle('login:' + ip, 5);
      const b = json(await rawBody(req));
      const x = createHmac('sha256', secret).update(String(b.password)).digest();
      const y = createHmac('sha256', secret).update(opts.adminPassword).digest();
      if (!timingSafeEqual(x, y)) throw new HttpError(403, 'Wrong password.');
      const exp = String(now().getTime() + 12 * 3600_000);
      return send(res, 200, { token: `${exp}.${sign(exp)}` });
    }
    if (p.startsWith('/api/admin/')) {
      if (!tokenOk(req.headers.authorization)) throw new HttpError(401, 'Please sign in again.');
      if (m === 'GET' && p === '/api/admin/conversations') return send(res, 200, [...convs.values()].map(({ state: _s, ...c }) => c));
      if (m === 'GET' && p === '/api/admin/kb') return send(res, 200, kb);
      if (m === 'GET' && p === '/api/admin/status') return send(res, 200, { mode: useClaude ? 'claude' : 'local', aiError });
      if (m === 'PUT' && p === '/api/admin/kb') {
        try {
          kb = validateKb(json(await rawBody(req)) as unknown as KnowledgeBase);
        } catch (e) {
          if (e instanceof HttpError) throw e;
          throw new HttpError(400, e instanceof Error ? e.message : 'Invalid knowledge base.');
        }
        index = new FaqIndex(kb.faqs);
        writeFileSync(kbFile, JSON.stringify(kb, null, 2));
        return send(res, 200, kb);
      }
    }
    throw new HttpError(404, 'Not found.');
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/webhooks/')) return false;
    if (opts.corsOrigin && url.pathname.startsWith('/api/')) {
      res.setHeader('Access-Control-Allow-Origin', opts.corsOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return true;
      }
    }
    try {
      await route(req, res, url);
    } catch (e) {
      if (res.headersSent) {
        res.end();
      } else if (e instanceof HttpError) {
        send(res, e.status, { error: e.message });
      } else {
        console.error(e);
        send(res, 500, { error: 'Something went wrong on our side.' });
      }
    }
    return true;
  }

  return { handle, flush: () => writeFileSync(convFile, JSON.stringify([...convs.values()])) };
}
