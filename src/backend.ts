// The screens talk to one of two back ends: the browser-only demo (built-in engine, data in
// localStorage, works on any static host) or the Node server (Claude when configured).
import { FaqIndex, newState, reply as engineReply, type BotReply } from './lib/engine.ts';
import { DEFAULT_KB, type KnowledgeBase, type Store } from './lib/kb.ts';
import { seedConversations, validateKb, type Conversation } from './lib/log.ts';

export interface Config {
  mode: 'demo' | 'local' | 'claude';
  store: Store;
  channels: { line: boolean; discord: boolean };
}

export interface Backend {
  config(): Promise<Config>;
  chat(conversationId: string | null, message: string, onDelta: (t: string) => void): Promise<{ conversationId: string; reply: BotReply }>;
  rate(conversationId: string, rating: 'up' | 'down'): Promise<void>;
  login(password: string): Promise<void>;
  logout(): void;
  isAdmin(): boolean;
  conversations(): Promise<Conversation[]>;
  kb(): Promise<KnowledgeBase>;
  saveKb(kb: KnowledgeBase): Promise<KnowledgeBase>;
  reset?(): Promise<void>;
  /** Server only: the last AI failure (bad key, no credit, timeout) since the last good answer. */
  status?(): Promise<{ aiError: { at: string; message: string } | null }>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rid = () => Math.random().toString(36).slice(2, 12);

const KEY = 'fern-demo-v1';
interface Saved {
  kb: KnowledgeBase;
  convs: Conversation[];
}

export class DemoBackend implements Backend {
  private data: Saved;
  private index: FaqIndex;
  private admin = false;

  constructor() {
    let saved: Saved | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
      this.admin = sessionStorage.getItem(KEY + ':admin') === '1';
    } catch {
      saved = null;
    }
    this.data = saved?.kb && saved.convs ? saved : { kb: DEFAULT_KB, convs: seedConversations(new Date()) };
    this.index = new FaqIndex(this.data.kb.faqs);
  }

  private save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      /* private mode: the demo still works for this visit */
    }
  }

  async config(): Promise<Config> {
    return { mode: 'demo', store: this.data.kb.store, channels: { line: false, discord: false } };
  }

  async chat(conversationId: string | null, message: string, onDelta: (t: string) => void) {
    const at = new Date().toISOString();
    let conv = this.data.convs.find((c) => c.id === conversationId);
    if (!conv) {
      conv = { id: `web-${rid()}`, channel: 'web', started: at, updated: at, messages: [], handoff: false, state: newState() };
      this.data.convs.push(conv);
    }
    conv.messages.push({ role: 'user', text: message, at });
    const r = engineReply(this.data.kb, conv.state ?? newState(), message, this.index);
    conv.state = r.state;
    // A short pause and word-by-word reveal, as a live assistant would stream it.
    await sleep(450 + Math.min(600, message.length * 6));
    for (const chunk of r.reply.text.match(/\S+\s*/g) ?? []) {
      onDelta(chunk);
      await sleep(16);
    }
    conv.messages.push({ role: 'bot', text: r.reply.text, at: new Date().toISOString(), intent: r.reply.intent, sources: r.reply.sources });
    conv.handoff ||= !!r.reply.handoff;
    conv.updated = new Date().toISOString();
    this.save();
    return { conversationId: conv.id, reply: r.reply };
  }

  async rate(id: string, rating: 'up' | 'down') {
    const c = this.data.convs.find((x) => x.id === id);
    if (c) c.rating = rating;
    this.save();
  }

  async login(password: string) {
    await sleep(200);
    if (password !== 'demo') throw new Error('Wrong password. In this demo it is “demo”.');
    this.admin = true;
    try {
      sessionStorage.setItem(KEY + ':admin', '1');
    } catch {
      /* ignore */
    }
  }
  logout() {
    this.admin = false;
    try {
      sessionStorage.removeItem(KEY + ':admin');
    } catch {
      /* ignore */
    }
  }
  isAdmin() {
    return this.admin;
  }
  async conversations() {
    return structuredClone(this.data.convs);
  }
  async kb() {
    return structuredClone(this.data.kb);
  }
  async saveKb(kb: KnowledgeBase) {
    this.data.kb = validateKb(kb);
    this.index = new FaqIndex(this.data.kb.faqs);
    this.save();
    return structuredClone(this.data.kb);
  }
  async reset() {
    this.data = { kb: DEFAULT_KB, convs: seedConversations(new Date()) };
    this.index = new FaqIndex(DEFAULT_KB.faqs);
    this.save();
  }
}

export class ApiBackend implements Backend {
  private base: string;
  private token: string | null = null;

  constructor(base: string) {
    this.base = base.replace(/\/$/, '');
    try {
      this.token = sessionStorage.getItem('fern-admin');
    } catch {
      this.token = null;
    }
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      if (res.status === 401) this.logout();
      throw new Error(data.error ?? `Server error (${res.status})`);
    }
    return data as T;
  }

  config() {
    return this.call<Config>('GET', '/api/config');
  }

  async chat(conversationId: string | null, message: string, onDelta: (t: string) => void) {
    const res = await fetch(this.base + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId, message }) });
    if (!res.ok || !res.body) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error ?? 'The assistant is unavailable right now.');
    }
    // Read the server-sent events as they arrive.
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    let id = conversationId ?? '';
    let reply: BotReply | null = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let cut: number;
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, cut).replace(/^data: /, '');
        buf = buf.slice(cut + 2);
        const ev = JSON.parse(line) as { type: string; conversationId?: string; text?: string; reply?: BotReply };
        if (ev.type === 'start') id = ev.conversationId!;
        else if (ev.type === 'delta') onDelta(ev.text!);
        else if (ev.type === 'done') reply = ev.reply!;
      }
    }
    if (!reply) throw new Error('The reply was cut off. Please try again.');
    return { conversationId: id, reply };
  }

  async rate(id: string, rating: 'up' | 'down') {
    await this.call('POST', '/api/rate', { conversationId: id, rating });
  }
  async login(password: string) {
    const { token } = await this.call<{ token: string }>('POST', '/api/admin/login', { password });
    this.token = token;
    try {
      sessionStorage.setItem('fern-admin', token);
    } catch {
      /* ignore */
    }
  }
  logout() {
    this.token = null;
    try {
      sessionStorage.removeItem('fern-admin');
    } catch {
      /* ignore */
    }
  }
  isAdmin() {
    return !!this.token;
  }
  conversations() {
    return this.call<Conversation[]>('GET', '/api/admin/conversations');
  }
  kb() {
    return this.call<KnowledgeBase>('GET', '/api/admin/kb');
  }
  saveKb(kb: KnowledgeBase) {
    return this.call<KnowledgeBase>('PUT', '/api/admin/kb', kb);
  }
  status() {
    return this.call<{ aiError: { at: string; message: string } | null }>('GET', '/api/admin/status');
  }
}

export const backend: Backend = import.meta.env.VITE_BACKEND === 'server' ? new ApiBackend(import.meta.env.VITE_API_URL ?? '') : new DemoBackend();
