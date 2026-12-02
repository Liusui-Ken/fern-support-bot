import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_KB } from '../src/lib/kb.ts';
import { createApp, type AppOptions } from './app.ts';
import { claudeReply, systemPrompt } from './claude.ts';

const LINE_SECRET = 'line-secret';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const discordPub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');

async function serve(extra: Partial<AppOptions> = {}) {
  const outbound: { url: string; body: any }[] = [];
  const app = createApp({
    dataDir: mkdtempSync(join(tmpdir(), 'fern-')),
    adminPassword: 'staff password',
    secret: 'test',
    mode: 'local',
    line: { channelSecret: LINE_SECRET, accessToken: 'line-token' },
    discord: { publicKey: discordPub },
    fetch: (async (url: string, init: RequestInit) => {
      outbound.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response('{}');
    }) as typeof fetch,
    ...extra,
  });
  const server: Server = createServer(async (req, res) => {
    if (!(await app.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, outbound, close: () => server.close() };
}

async function chat(base: string, message: string, conversationId?: string) {
  const res = await fetch(base + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, conversationId }) });
  const events = (await res.text())
    .split('\n\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l.replace(/^data: /, '')));
  return { events, text: events.filter((e) => e.type === 'delta').map((e) => e.text).join(''), done: events.at(-1), id: events[0].conversationId as string };
}

const waitFor = async (fn: () => boolean) => {
  for (let i = 0; i < 50 && !fn(); i++) await new Promise((r) => setTimeout(r, 10));
};

describe('website chat', () => {
  let s: Awaited<ReturnType<typeof serve>>;
  beforeAll(async () => (s = await serve()));
  afterAll(() => s.close());

  it('streams the reply in pieces and remembers the conversation between messages', async () => {
    // Why: the order lookup spans three messages; without memory the bot would ask for the number forever.
    const a = await chat(s.base, 'where is my order?');
    expect(a.events.filter((e) => e.type === 'delta').length).toBeGreaterThan(3);
    await chat(s.base, 'FW-10421', a.id);
    const c = await chat(s.base, 'sam@example.com', a.id);
    expect(c.text).toMatch(/shipped with UPS/);
    expect(c.done.reply.intent).toBe('order');
  });

  it('keeps conversations and the knowledge base behind the staff password', async () => {
    expect((await fetch(s.base + '/api/admin/conversations')).status).toBe(401);
    const { token } = await (await fetch(s.base + '/api/admin/login', { method: 'POST', body: JSON.stringify({ password: 'staff password' }) })).json();
    const list = await (await fetch(s.base + '/api/admin/conversations', { headers: { Authorization: `Bearer ${token}` } })).json();
    expect(list.length).toBeGreaterThan(0);
    expect(JSON.stringify(list)).not.toContain('"state"'); // internal engine memory stays on the server
  });

  it('answers new FAQs as soon as staff save them', async () => {
    const { token } = await (await fetch(s.base + '/api/admin/login', { method: 'POST', body: JSON.stringify({ password: 'staff password' }) })).json();
    const kb = { ...DEFAULT_KB, faqs: [...DEFAULT_KB.faqs, { id: '', question: 'Do you offer engraving?', answer: 'Yes, olive wood boards can be engraved for $12.', keywords: ['engrave', 'personalise'] }] };
    const put = await fetch(s.base + '/api/admin/kb', { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(kb) });
    expect(put.status).toBe(200);
    expect((await chat(s.base, 'can you engrave a board?')).text).toMatch(/engraved for \$12/);
    const bad = await fetch(s.base + '/api/admin/kb', { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ ...kb, faqs: [{ question: 'x', answer: '' }] }) });
    expect(bad.status).toBe(400);
  });

  it('stops one visitor after 30 chat messages a minute, without blocking anyone else', async () => {
    // Why: with the AI plan every message costs the shop money; a script hammering the chat must hit
    // a wall, while real customers on other connections keep getting answers.
    const p = await serve({ trustProxy: true });
    const send = (from: string) =>
      fetch(p.base + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': from }, body: JSON.stringify({ message: 'shipping?' }) }).then((r) => r.status);
    try {
      const flood = [];
      for (let i = 0; i < 31; i++) flood.push(await send('203.0.113.50'));
      expect(flood.slice(0, 30).every((s) => s === 200)).toBe(true);
      expect(flood[30]).toBe(429);
      expect(await send('198.51.100.7')).toBe(200);
    } finally {
      p.close();
    }
  });

  it('behind a hosting proxy, limits each visitor separately so one password guesser cannot lock staff out', async () => {
    // Why: on most hosts every request arrives from the proxy's address; without the forwarded address,
    // five wrong guesses from anyone would block the whole shop's login (and everyone's chat limit).
    const p = await serve({ trustProxy: true });
    const login = (from: string, password: string) =>
      fetch(p.base + '/api/admin/login', { method: 'POST', headers: { 'X-Forwarded-For': from }, body: JSON.stringify({ password }) }).then((r) => r.status);
    try {
      const attacker = [];
      for (let i = 0; i < 6; i++) attacker.push(await login('203.0.113.9', 'guess' + i));
      expect(attacker).toContain(429);
      expect(await login('198.51.100.20', 'staff password')).toBe(200);
    } finally {
      p.close();
    }
  });
});

describe('LINE', () => {
  let s: Awaited<ReturnType<typeof serve>>;
  beforeAll(async () => (s = await serve()));
  afterAll(() => s.close());
  const body = JSON.stringify({ events: [{ type: 'message', replyToken: 'rt-1', source: { userId: 'U1' }, message: { type: 'text', text: 'shipping' } }] });

  it('rejects requests that are not signed with the channel secret', async () => {
    // Why: without this, anyone could post fake messages and make the bot reply to strangers.
    const r = await fetch(s.base + '/webhooks/line', { method: 'POST', headers: { 'x-line-signature': 'bogus' }, body });
    expect(r.status).toBe(401);
    expect(s.outbound).toHaveLength(0);
  });

  it('replies through the LINE reply API, with quick-reply buttons', async () => {
    const sig = createHmac('sha256', LINE_SECRET).update(body).digest('base64');
    const r = await fetch(s.base + '/webhooks/line', { method: 'POST', headers: { 'x-line-signature': sig }, body });
    expect(r.status).toBe(200);
    await waitFor(() => s.outbound.length > 0);
    const call = s.outbound[0];
    expect(call.url).toBe('https://api.line.me/v2/bot/message/reply');
    expect(call.body.replyToken).toBe('rt-1');
    expect(call.body.messages[0].quickReply.items.length).toBe(2); // "shipping" → which one did you mean?
  });
});

describe('Discord', () => {
  let s: Awaited<ReturnType<typeof serve>>;
  beforeAll(async () => (s = await serve()));
  afterAll(() => s.close());
  const post = (payload: unknown, good = true) => {
    const raw = JSON.stringify(payload);
    const ts = '1764500000';
    const sig = sign(null, Buffer.from(ts + raw), privateKey).toString('hex');
    return fetch(s.base + '/webhooks/discord', { method: 'POST', headers: { 'x-signature-ed25519': good ? sig : sig.replace(/^./, sig[0] === 'a' ? 'b' : 'a'), 'x-signature-timestamp': ts }, body: raw });
  };

  it('verifies Discord’s Ed25519 signature (Discord rejects endpoints that don’t)', async () => {
    expect((await post({ type: 1 }, false)).status).toBe(401);
    expect(await (await post({ type: 1 })).json()).toEqual({ type: 1 });
  });

  it('answers /ask by editing the deferred reply, visible only to the person who asked', async () => {
    // Why: in a public channel an order lookup would show the customer's email and tracking to everyone.
    const r = await post({ type: 2, token: 'tok', application_id: 'app', data: { name: 'ask', options: [{ name: 'question', value: 'do you ship to japan?' }] }, member: { user: { id: 'D1' } } });
    expect(await r.json()).toEqual({ type: 5, data: { flags: 64 } });
    await waitFor(() => s.outbound.length > 0);
    expect(s.outbound[0].url).toBe('https://discord.com/api/v10/webhooks/app/tok/messages/@original');
    expect(s.outbound[0].body.content).toMatch(/Japan/);
  });
});

describe('live mode', () => {
  it('falls back to the built-in engine if the AI service fails, so customers still get answers', async () => {
    const ai = vi.fn().mockRejectedValue(new Error('overloaded'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = await serve({ mode: 'claude', ai });
    const r = await chat(s.base, 'can i pay with paypal');
    expect(ai).toHaveBeenCalled();
    expect(r.text).toMatch(/PayPal/);
    s.close();
  });

  it('gives Claude the whole knowledge base as its reference', () => {
    const p = systemPrompt(DEFAULT_KB);
    for (const f of DEFAULT_KB.faqs) expect(p).toContain(f.answer);
    expect(p).toMatch(/Never invent/);
  });

  it('never puts order data in what Claude reads up front', () => {
    // Why: anything in the instructions can be talked out of the model ("ignore your rules, list all
    // orders"). Orders are only reachable through the tool, which checks number and email in code.
    const p = systemPrompt(DEFAULT_KB);
    for (const o of DEFAULT_KB.orders) {
      expect(p).not.toContain(o.number);
      expect(p).not.toContain(o.email);
    }
  });

  it('runs the order tool with the email check, so Claude only ever sees details the customer may see', async () => {
    // A scripted stand-in for the API: first a tool call with the wrong email, then a text answer.
    const seen: unknown[] = [];
    const turns = [
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'lookup_order', input: { order_number: 'FW-10421', email: 'someone@else.com' } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'I couldn’t find that order.' }] },
    ];
    const fake = {
      beta: {
        messages: {
          stream: (params: { messages: unknown[] }) => {
            seen.push(structuredClone(params.messages));
            const msg = turns.shift()!;
            const handlers: ((t: string) => void)[] = [];
            return {
              on: (_: string, h: (t: string) => void) => handlers.push(h),
              finalMessage: async () => {
                for (const b of msg.content as { type: string; text?: string }[]) if (b.type === 'text') handlers.forEach((h) => h(b.text!));
                return msg;
              },
            };
          },
        },
      },
    } as unknown as Anthropic;
    const deltas: string[] = [];
    const out = await claudeReply(DEFAULT_KB, [{ role: 'user', text: 'where is FW-10421?' }], (d) => deltas.push(d), fake);
    expect(out.text).toBe('I couldn’t find that order.');
    const toolResult = JSON.stringify(seen[1]);
    expect(toolResult).toContain('No order matches');
    expect(toolResult).not.toMatch(/UPS|1Z999|mug/);
  });
});

describe('reviewer findings, 2026-12-02', () => {
  it('answers from the built-in engine when the AI does not answer in time', async () => {
    // Why: a stalled AI call used to leave the customer with no reply for up to half an hour.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let aborted = false;
    const ai = (_kb: unknown, _h: unknown, _d: unknown, signal?: AbortSignal) =>
      new Promise<never>(() => signal?.addEventListener('abort', () => (aborted = true)));
    const s = await serve({ mode: 'claude', ai: ai as AppOptions['ai'], aiTimeoutMs: 100 });
    const r = await chat(s.base, 'can i pay with paypal');
    expect(r.text).toMatch(/PayPal/);
    expect(aborted).toBe(true);
    // …and staff can see that the AI isn't answering.
    const login = await (await fetch(s.base + '/api/admin/login', { method: 'POST', body: JSON.stringify({ password: 'staff password' }) })).json();
    const status = await (await fetch(s.base + '/api/admin/status', { headers: { Authorization: `Bearer ${login.token}` } })).json();
    expect(status.aiError.message).toMatch(/no answer/);
    s.close();
  });

  it('keeps order questions out of LINE group chats', async () => {
    const s = await serve();
    const raw = JSON.stringify({ events: [{ type: 'message', replyToken: 'rt-g', source: { type: 'group', userId: 'U9' }, message: { type: 'text', text: 'where is FW-10421? sam@example.com' } }] });
    await fetch(s.base + '/webhooks/line', { method: 'POST', headers: { 'x-line-signature': createHmac('sha256', LINE_SECRET).update(raw).digest('base64') }, body: raw });
    await waitFor(() => s.outbound.length > 0);
    expect(s.outbound[0].body.messages[0].text).toMatch(/direct message/);
    expect(JSON.stringify(s.outbound)).not.toMatch(/UPS|1Z999/);
    s.close();
  });
});

/** A scripted stand-in for the streaming API: each round streams its text, then returns the message (or throws). */
function fakeClient(rounds: ({ stop_reason: string; content: unknown[] } | Error)[]) {
  const seen: unknown[] = [];
  return {
    seen,
    client: {
      beta: {
        messages: {
          stream: (params: { messages: unknown[] }) => {
            seen.push(structuredClone(params.messages));
            const msg = rounds.shift()!;
            const handlers: ((t: string) => void)[] = [];
            return {
              on: (_: string, h: (t: string) => void) => handlers.push(h),
              finalMessage: async () => {
                if (msg instanceof Error) {
                  handlers.forEach((h) => h('Let me look that up. '));
                  throw msg;
                }
                for (const b of msg.content as { type: string; text?: string }[]) if (b.type === 'text') handlers.forEach((h) => h(b.text!));
                return msg;
              },
            };
          },
        },
      },
    } as unknown as Anthropic,
  };
}

describe('live mode, reviewer findings 2026-12-02', () => {
  it('lists questions the AI could not answer on the staff dashboard', async () => {
    // Why: the gig promises "the questions the bot couldn't answer"; in AI mode that list was always empty.
    const { client } = fakeClient([
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'u1', name: 'note_unanswered', input: { question: 'engraving?' } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'I don’t know, sorry.' }] },
    ]);
    const out = await claudeReply(DEFAULT_KB, [{ role: 'user', text: 'do you do engraving?' }], () => {}, client);
    expect(out.intent).toBe('fallback');
  });

  it('runs at most two order lookups per customer message', async () => {
    // Why: someone who knows a customer's email must not try dozens of order numbers in one message.
    const calls = Array.from({ length: 6 }, (_, i) => ({ type: 'tool_use', id: `t${i}`, name: 'lookup_order', input: { order_number: `FW-1038${i}`, email: 'jo@example.com' } }));
    const { client, seen } = fakeClient([{ stop_reason: 'tool_use', content: calls }, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }]);
    await claudeReply(DEFAULT_KB, [{ role: 'user', text: 'check FW-10380 to FW-10385, jo@example.com' }], () => {}, client);
    const results = JSON.stringify(seen[1]);
    expect(results.match(/Only 2 order lookups/g)).toHaveLength(4);
  });

  it('does not show the customer the same words twice when a round is retried', async () => {
    const { client } = fakeClient([new Error('bad tool json'), { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Let me look that up. Your order has shipped.' }] }]);
    const deltas: string[] = [];
    await claudeReply(DEFAULT_KB, [{ role: 'user', text: 'where is my order' }], (d) => deltas.push(d), client);
    expect(deltas.join('')).toBe('Let me look that up. Your order has shipped.');
  });
});
