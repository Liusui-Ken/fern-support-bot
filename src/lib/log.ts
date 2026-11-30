// Conversation records and the numbers staff see in the admin. Shared by browser and server.
import type { ConvState, Intent } from './engine.ts';
import type { KnowledgeBase } from './kb.ts';

export type Channel = 'web' | 'line' | 'discord';

export interface LogMessage {
  role: 'user' | 'bot';
  text: string;
  at: string;
  intent?: Intent;
  sources?: string[];
}

export interface Conversation {
  id: string;
  channel: Channel;
  started: string;
  updated: string;
  messages: LogMessage[];
  handoff: boolean;
  rating?: 'up' | 'down';
  /** Demo engine memory (what it is waiting for). */
  state?: ConvState;
}

export interface Stats {
  conversations: number;
  messages: number;
  /** Share of customer messages the bot answered itself (not "I don't know", not a handoff). */
  answeredRate: number;
  handoffs: number;
  rated: number;
  helpfulRate: number;
  byChannel: Record<Channel, number>;
  topFaqs: { id: string; question: string; count: number }[];
  unanswered: { text: string; at: string; conversationId: string }[];
}

export function stats(convs: Conversation[], kb: KnowledgeBase): Stats {
  let userMsgs = 0;
  let answered = 0;
  const faqCount = new Map<string, number>();
  const unanswered: Stats['unanswered'] = [];
  const byChannel: Record<Channel, number> = { web: 0, line: 0, discord: 0 };
  for (const c of convs) {
    byChannel[c.channel]++;
    c.messages.forEach((m, i) => {
      if (m.role === 'user') userMsgs++;
      if (m.role !== 'bot') return;
      if (m.intent && m.intent !== 'fallback' && m.intent !== 'handoff') answered++;
      for (const s of m.sources ?? []) if (m.intent === 'faq') faqCount.set(s, (faqCount.get(s) ?? 0) + 1);
      const asked = c.messages[i - 1];
      if (m.intent === 'fallback' && asked?.role === 'user') unanswered.push({ text: asked.text, at: asked.at, conversationId: c.id });
    });
  }
  const rated = convs.filter((c) => c.rating).length;
  return {
    conversations: convs.length,
    messages: userMsgs,
    answeredRate: userMsgs ? answered / userMsgs : 0,
    handoffs: convs.filter((c) => c.handoff).length,
    rated,
    helpfulRate: rated ? convs.filter((c) => c.rating === 'up').length / rated : 0,
    byChannel,
    topFaqs: [...faqCount.entries()]
      .map(([id, count]) => ({ id, count, question: kb.faqs.find((f) => f.id === id)?.question ?? id }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
    unanswered: unanswered.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 20),
  };
}

/** Check an edited knowledge base before saving it, so the bot never runs on a broken one. */
export function validateKb(kb: KnowledgeBase): KnowledgeBase {
  if (!kb?.store?.name || !Array.isArray(kb.faqs) || !Array.isArray(kb.products) || !Array.isArray(kb.orders)) throw new Error('The knowledge base is missing a section.');
  const ids = new Set<string>();
  const faqs = kb.faqs.map((f, i) => {
    const question = String(f.question ?? '').trim().slice(0, 200);
    const answer = String(f.answer ?? '').trim().slice(0, 2000);
    if (!question || !answer) throw new Error(`FAQ ${i + 1} needs both a question and an answer.`);
    let id = String(f.id || question.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 60) || `faq-${i + 1}`;
    while (ids.has(id)) id += '-2';
    ids.add(id);
    const keywords = (Array.isArray(f.keywords) ? f.keywords : []).map((k) => String(k).trim().toLowerCase()).filter(Boolean).slice(0, 30);
    return { id, question, answer, keywords };
  });
  return { ...kb, faqs };
}

/** Seed conversations so the demo admin has something to show on first visit. */
export function seedConversations(now: Date): Conversation[] {
  const t = (minsAgo: number) => new Date(now.getTime() - minsAgo * 60_000).toISOString();
  const conv = (id: string, channel: Channel, ago: number, msgs: [LogMessage['role'], string, Intent?, string[]?][], extra: Partial<Conversation> = {}): Conversation => ({
    id,
    channel,
    started: t(ago),
    updated: t(ago - msgs.length),
    handoff: false,
    messages: msgs.map(([role, text, intent, sources], i) => ({ role, text, at: t(ago - i), intent, sources })),
    ...extra,
  });
  return [
    conv('demo-1', 'web', 30, [
      ['user', 'is shipping free?'],
      ['bot', 'Standard shipping is free on orders over $75, otherwise it’s $6.95. Express shipping is $14.95 on any order.', 'faq', ['shipping-cost']],
      ['user', 'thanks!'],
      ['bot', 'You’re welcome! Anything else I can help with?', 'thanks'],
    ], { rating: 'up' }),
    conv('demo-2', 'line', 95, [
      ['user', 'where is my order'],
      ['bot', 'Happy to check on your order. What’s your order number?', 'order'],
      ['user', 'FW-10421 sam@example.com'],
      ['bot', 'Good news: order FW-10421 has shipped with UPS. Expected delivery: Thursday, December 3.', 'order'],
    ], { rating: 'up' }),
    conv('demo-3', 'web', 160, [
      ['user', 'do you do engraving on the boards?'],
      ['bot', 'I’m not sure about that one, and I’d rather not guess.', 'fallback'],
      ['user', 'talk to a person'],
      ['bot', 'Of course. I’ve passed this conversation to the Fernwood Home team.', 'handoff'],
    ], { handoff: true }),
    conv('demo-4', 'discord', 300, [
      ['user', 'can I return a sale item?'],
      ['bot', 'You can return unused items within 30 days of delivery for a full refund. Sale items and personalised pieces can’t be returned.', 'faq', ['returns']],
    ]),
    conv('demo-5', 'web', 520, [
      ['user', 'my mug arrived chipped'],
      ['bot', 'I’m sorry about that! Please send a photo of the damage and your order number to help@fernwood.example within 7 days of delivery.', 'faq', ['damaged']],
    ], { rating: 'up' }),
    conv('demo-6', 'web', 900, [
      ['user', 'do you have a store in seattle'],
      ['bot', 'I’m not sure about that one, and I’d rather not guess.', 'fallback'],
    ], { rating: 'down' }),
  ];
}
