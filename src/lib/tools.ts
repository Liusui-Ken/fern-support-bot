// The bot's "hands": order lookup and product search. Used by the demo engine and exposed to Claude
// as tools in live mode, so both modes give the same facts.
import type { KnowledgeBase, Order, Product } from './kb.ts';
import { tokens } from './text.ts';

/** An order number in a free-text message: needs the FW- prefix, so a zip code (10001) or a
 *  quantity ("12000 napkins") isn't taken for one. */
export const ORDER_RE = /\bfw[-\s]?(1\d{4})\b/i;
/** When we asked for the order number (or the AI passes one), the bare digits are enough. */
export const ORDER_NUMBER_RE = /\b(?:fw[-\s]?)?(1\d{4})\b/i;
/** Only characters an address can have, so "email:sam@x.com", "(sam@x.com)" and "<sam@x.com>" all work. */
export const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i;

export type OrderResult = { ok: true; order: Order } | { ok: false; reason: 'not-found' | 'email-mismatch' };

/**
 * Order details are only shown when the email matches the order, so nobody can read someone
 * else's order by guessing numbers. Both failures give the same answer to the customer.
 */
export function lookupOrder(kb: KnowledgeBase, number: string, email: string): OrderResult {
  const m = ORDER_NUMBER_RE.exec(number);
  const order = m ? kb.orders.find((o) => o.number === `FW-${m[1]}`) : undefined;
  if (!order) return { ok: false, reason: 'not-found' };
  if (order.email.toLowerCase() !== email.trim().toLowerCase()) return { ok: false, reason: 'email-mismatch' };
  return { ok: true, order };
}

export function describeOrder(o: Order): string {
  const items = o.items.join(', ');
  switch (o.status) {
    case 'processing':
      return `Order ${o.number} (${items}) is being prepared and ${o.eta ?? 'will ship within 1–2 business days'}. You’ll get a tracking link by email when it ships.`;
    case 'shipped':
      return `Good news: order ${o.number} (${items}) has shipped with ${o.carrier}. Tracking number: ${o.tracking}. Expected delivery: ${o.eta}.`;
    case 'delivered':
      return `Order ${o.number} (${items}) was delivered by ${o.carrier} (tracking ${o.tracking}). If anything’s wrong with it, just tell me.`;
    case 'cancelled':
      return `Order ${o.number} (${items}) was cancelled and fully refunded. Refunds reach your card within 5 business days.`;
  }
}

/** Products whose name, category or description share words with the query, best first. */
export function searchProducts(kb: KnowledgeBase, query: string, limit = 4): Product[] {
  const q = new Set(tokens(query));
  if (!q.size) return [];
  const scored = kb.products
    .map((p) => {
      const name = tokens(p.name);
      const cat = tokens(p.category);
      const desc = tokens(p.description);
      const score = name.filter((t) => q.has(t)).length * 3 + cat.filter((t) => q.has(t)).length * 2 + desc.filter((t) => q.has(t)).length;
      return { p, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.p);
}

export function describeProducts(ps: Product[]): string {
  return ps
    .map((p) => `• ${p.name}: $${p.price}${p.stock === 0 ? ' (sold out)' : p.stock < 10 ? ` (only ${p.stock} left)` : ''}. ${p.description}`)
    .join('\n');
}
