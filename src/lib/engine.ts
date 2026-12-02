// Demo-mode brain: answers from the knowledge base with classic retrieval (BM25), keeps track of
// what it is waiting for (an order number, then the email), asks which topic was meant when two
// answers fit, and hands over to a person when it doesn't know. No AI, no network, runs anywhere.
import type { Faq, KnowledgeBase } from './kb.ts';
import { normalize, tokens } from './text.ts';
import { describeOrder, describeProducts, EMAIL_RE, lookupOrder, ORDER_NUMBER_RE, ORDER_RE, searchProducts } from './tools.ts';

export type Intent = 'greeting' | 'thanks' | 'handoff' | 'order' | 'product' | 'faq' | 'clarify' | 'fallback';

export interface BotReply {
  text: string;
  intent: Intent;
  /** Quick-reply buttons to show under the message. */
  suggestions: string[];
  /** FAQ ids the answer came from, shown to staff in the admin. */
  sources: string[];
  handoff?: boolean;
}

export interface ConvState {
  /** Waiting for the customer to give us something. */
  pending?: { kind: 'order-number' } | { kind: 'order-email'; number: string } | { kind: 'clarify'; options: string[] };
  misses: number;
  lastTopic?: string;
}

export const newState = (): ConvState => ({ misses: 0 });

// ---------------------------------------------------------------- retrieval

interface Field {
  tf: Map<string, number>;
  len: number;
}
interface Doc {
  faq: Faq;
  /** Question + keywords: what the FAQ is about. */
  head: Field;
  /** The answer text: weaker evidence, it mentions side topics too. */
  body: Field;
  phrases: string[];
}

const field = (words: string[]): Field => {
  const tf = new Map<string, number>();
  for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
  return { tf, len: words.length };
};

export interface Match {
  faq: Faq;
  score: number;
}

/** Edit distance where swapping two neighbouring letters ("retrun") counts as one edit. */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** BM25F-style: question and keywords count fully, the answer text at 35 %. */
export class FaqIndex {
  private docs: Doc[];
  private df = new Map<string, number>();
  private avgHead: number;
  private avgBody: number;

  constructor(faqs: Faq[]) {
    this.docs = faqs.map((faq) => {
      const head = field([...tokens(faq.question), ...faq.keywords.flatMap((k) => tokens(k))]);
      const body = field(tokens(faq.answer));
      for (const w of new Set([...head.tf.keys(), ...body.tf.keys()])) this.df.set(w, (this.df.get(w) ?? 0) + 1);
      return { faq, head, body, phrases: faq.keywords.filter((k) => k.includes(' ')).map((k) => normalize(k)) };
    });
    const n = Math.max(1, this.docs.length);
    this.avgHead = this.docs.reduce((t, d) => t + d.head.len, 0) / n;
    this.avgBody = this.docs.reduce((t, d) => t + d.body.len, 0) / n;
  }

  /**
   * Customers type fast: "retrun", "dishwaser", "delivry". A word the knowledge base doesn't
   * contain is read as the one known word it is a single slip away from. Only for words of five
   * letters or more, only with the same first letter (typos rarely hit it, while "candle" and
   * "handle" are different words), and only when exactly one known word is that close.
   */
  private correct(w: string): string {
    if (w.length < 5 || this.df.has(w)) return w;
    const near = [...this.df.keys()].filter((v) => v[0] === w[0] && Math.abs(v.length - w.length) <= 1 && editDistance(v, w) === 1);
    return near.length === 1 ? near[0] : w;
  }

  /** The query's words as the index reads them (typos corrected). */
  terms(query: string): string[] {
    return [...new Set(tokens(query).map((w) => this.correct(w)))];
  }

  /**
   * Another good match that is specifically about a word of the question which the best answer
   * never mentions: "how much is shipping to the UK?" is about international shipping, even
   * though "How much is shipping?" shares more words with it.
   */
  rival(query: string, best: Faq, need: number): Match | undefined {
    const doc = (f: Faq) => this.docs.find((d) => d.faq === f)!;
    const top = doc(best);
    const others = this.search(query).filter((m) => m.faq !== best);
    const missing = this.terms(query).filter((w) => !top.head.tf.has(w) && !top.body.tf.has(w));
    return others.find((m) => m.score >= need / 2 && missing.some((w) => doc(m.faq).head.tf.has(w)));
  }

  search(query: string): Match[] {
    const q = this.terms(query);
    const text = normalize(query);
    const N = this.docs.length;
    const k1 = 1.4;
    const b = 0.6;
    return this.docs
      .map((d) => {
        let score = 0;
        for (const w of q) {
          // Weighted term frequency across the two fields, then one BM25 saturation.
          const f = (d.head.tf.get(w) ?? 0) / (1 - b + (b * d.head.len) / this.avgHead) + (0.35 * (d.body.tf.get(w) ?? 0)) / (1 - b + (b * d.body.len) / this.avgBody);
          if (!f) continue;
          const idf = Math.log(1 + (N - (this.df.get(w) ?? 0) + 0.5) / ((this.df.get(w) ?? 0) + 0.5));
          score += (idf * f * (k1 + 1)) / (f + k1);
        }
        // A whole keyword phrase ("send back", "how long") is strong evidence.
        for (const p of d.phrases) if (text.includes(p)) score += 2.5;
        return { faq: d.faq, score };
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score);
  }
}

// Scores were calibrated on the sample questions in engine.test.ts. A one- or two-word message
// ("refunds") can't score as high as a full question, so the bar scales with its length.
const CONFIDENT = 3.2;
const bar = (message: string) => Math.min(CONFIDENT, 1.3 * Math.max(1, tokens(message).length));
const CLOSE = 0.82; // second answer within 82 % of the first = ambiguous

// ---------------------------------------------------------------- intents

const has = (text: string, re: RegExp) => re.test(text);
const GREETING = /^(hi|hello|hey|hiya|good (morning|afternoon|evening)|yo)\b[\s!.,]*$/;
const THANKS = /\b(thanks|thank you|thx|cheers|great,? that helps|perfect|bye|goodbye)\b/;
const HUMAN = /\b(human|real person|a person|someone|agent|representative|operator|speak to|talk to|call me|manager)\b/;
const ORDER_WORDS = /\b(my order|order status|where is my|wheres my|track|tracking|has it shipped|did it ship|package|parcel|delivery status)\b/;
const PRODUCT_WORDS = /\b(do you (have|sell|stock)|in stock|price of|how much (is|are|does)|cost of|sold out|available|looking for|recommend)\b/;
/** "my order" alone isn't a lookup: "can I cancel my order?" has an answer. These ask where it is. */
/** "My order arrived damaged" is about the damage, not where the order is. */
const DAMAGE_WORDS = /\b(damaged|broken|cracked|chipped|smashed|defective|faulty|wrong item)\b/;
const STATUS_WORDS = /\b(where is|wheres|status|track|tracking|shipped|arrived?|delivered|when will|hasn t|haven t|not received|still waiting|package|parcel)\b/;

/** Words that ask about the product itself ("tell me about the napkins", "mug colors"). */
// "sell", "stock", "carry" only ask whether the shop has it; they are not a topic of their own
// ("do you sell candles?" must not match "Do you sell wholesale?").
const ABOUT_PRODUCT = new Set(tokens('tell show info more details price cost size colors material made look like much many big come available long last sell stock carry buy'));

const FOLLOW_UP =/^(and|but|also|what about|how about|what if|same for|ok and|and for|for|to|via|with)\b/;

const DEFAULT_SUGGESTIONS = ['Where is my order?', 'Return policy', 'Shipping costs', 'Talk to a person'];

export function reply(kb: KnowledgeBase, state: ConvState, message: string, index = new FaqIndex(kb.faqs)): { reply: BotReply; state: ConvState } {
  const text = normalize(message);
  const s: ConvState = { ...state, pending: undefined };
  const out = (r: Omit<BotReply, 'suggestions' | 'sources'> & Partial<BotReply>, next: Partial<ConvState> = {}) => ({
    reply: { suggestions: [], sources: [], ...r },
    state: { ...s, ...next },
  });
  const clarify = (a: Faq, b: Faq) => {
    const options = [a.question, b.question];
    return out({ text: 'Just to be sure I give you the right answer, do you mean:', intent: 'clarify', suggestions: options, sources: [a.id, b.id] }, { pending: { kind: 'clarify', options } });
  };

  // This engine reads English. Letters but no Latin ones (Chinese, Japanese, Russian…): say so, not "didn't catch that".
  if (!/[a-z]/i.test(message) && /\p{L}/u.test(message)) {
    return out({
      text: `Sorry, I can only answer in English here. Could you ask in English? Or I can pass your question to the ${kb.store.name} team.`,
      intent: 'clarify',
      suggestions: ['Talk to a person', 'Shipping costs', 'Return policy'],
    });
  }
  if (!text) return out({ text: 'Sorry, I didn’t catch that. What can I help you with?', intent: 'clarify', suggestions: DEFAULT_SUGGESTIONS });

  // ---- answers to a question we asked
  const p = state.pending;
  if (p?.kind === 'order-email' || (p?.kind === 'order-number' && ORDER_NUMBER_RE.test(message))) {
    const number = p.kind === 'order-email' ? p.number : ORDER_NUMBER_RE.exec(message)![0];
    const email = EMAIL_RE.exec(message)?.[0];
    if (!email) {
      // A customer who moves on ("actually, what's your return policy?") gets that answer, not the
      // same request for an email again and again.
      const top = index.search(message)[0];
      const movedOn = (top && top.score >= bar(message)) || has(text, PRODUCT_WORDS) || ORDER_RE.test(message);
      if (p.kind === 'order-email' && !has(text, HUMAN) && !movedOn) {
        return out(
          { text: 'To keep your order private, I need the email address you used when ordering. If you’d rather not share it here, I can pass this to the team.', intent: 'order', suggestions: ['Talk to a person'] },
          { pending: { kind: 'order-email', number } },
        );
      }
    } else {
      return orderAnswer(kb, number, email, s);
    }
    if (p.kind === 'order-number') {
      return out({ text: 'Thanks! And what email address did you order with? I need it to confirm it’s your order.', intent: 'order' }, { pending: { kind: 'order-email', number } });
    }
  }
  if (p?.kind === 'clarify') {
    const pick = p.options.find((o) => normalize(o) === text) ?? p.options.find((o) => normalize(o).includes(text) && text.length > 3);
    if (pick) return faqAnswer(kb.faqs.find((f) => f.question === pick)!, index, s);
  }

  // ---- intents
  if (has(text, HUMAN)) {
    return out(
      {
        text: `Of course. I’ve passed this conversation to the ${kb.store.name} team. They reply by email (${kb.store.hours}). If you haven’t already, please share your email address so they can reach you.`,
        intent: 'handoff',
        handoff: true,
      },
      { misses: 0 },
    );
  }
  if (GREETING.test(text)) return out({ text: kb.store.greeting, intent: 'greeting', suggestions: DEFAULT_SUGGESTIONS });
  if (has(text, THANKS) && text.split(' ').length <= 6) {
    return out({ text: 'You’re welcome! Anything else I can help with?', intent: 'thanks', suggestions: ['No, that’s all', 'Shipping costs', 'Return policy'] });
  }

  // Bare digits count as an order number only next to other signs of an order question, so
  // "do you ship to New York 10001?" isn't one but "status of order 10433, my email is …" is.
  const orderContext = EMAIL_RE.test(message) || has(text, ORDER_WORDS) || /#\s?1\d{4}\b/.test(message);
  const orderNo = ORDER_RE.exec(message)?.[0] ?? (orderContext ? ORDER_NUMBER_RE.exec(message)?.[0] : undefined);
  if (orderNo || has(text, ORDER_WORDS)) {
    const email = EMAIL_RE.exec(message)?.[0];
    if (orderNo && email) return orderAnswer(kb, orderNo, email, s);
    if (orderNo) return out({ text: 'I can check that. What email address did you order with?', intent: 'order' }, { pending: { kind: 'order-email', number: orderNo } });
    // "where is my order" vs. "how long does shipping take": only the first needs a lookup.
    const generic = index.search(message)[0];
    const personalStatus = has(text, /\b(my|mine|i ordered|i placed)\b/) && has(text, STATUS_WORDS) && !has(text, DAMAGE_WORDS);
    if (!personalStatus && generic && generic.score >= bar(message)) return faqAnswer(generic.faq, index, s);
    return out({ text: 'Happy to check on your order. What’s your order number? It starts with FW-, like FW-10421, and it’s in your confirmation email.', intent: 'order' }, { pending: { kind: 'order-number' } });
  }

  const products = searchProducts(kb, message);
  const faqs = index.search(message);
  const top = faqs[0];
  const need = bar(message);
  const showProducts = (exact = true) => {
    const best = products.slice(0, has(text, /\b(what|which|show|any)\b/) ? 4 : 2);
    // "the small serving bowl", "the vase in blue", "linen aprons": a listing of other things would read as "yes".
    const intro = exact ? 'Here’s what we have:' : 'I’m not sure we have exactly that. Here’s the closest I found:';
    return out({ text: `${intro}\n${describeProducts(best)}`, intent: 'product', suggestions: ['Shipping costs', 'Do you offer gift wrapping?', 'How do I care for stoneware?'] }, { misses: 0 });
  };
  // A product name in the message doesn't make it a product question: "can I return a mug?" is
  // about returns. Take the product words out and read what is left.
  let unknownTopic = false;
  if (products.length) {
    const productWords = new Set(products.flatMap((p) => [...tokens(p.name), ...tokens(p.category)]));
    // Words the product's own description answers ("food safe", "burn") also count as asking about it.
    const described = new Set(products.slice(0, 2).flatMap((p) => tokens(p.description)));
    const rest = tokens(message).filter((w) => !productWords.has(w) && !described.has(w) && !ABOUT_PRODUCT.has(w));
    if (!rest.length) return showProducts();
    const [r] = index.search(rest.join(' '));
    // An answer whose question names one kind of product ("How do I care for stoneware?") must not
    // be given for another: the olive wood board must not be told it's dishwasher safe.
    // Only when a product is actually named: "is it dishwasher safe?" names none, even though
    // "safe" appears in a board's description ("food safe").
    const shopWords = new Set(kb.products.flatMap((p) => [...tokens(p.name), ...tokens(p.category)]));
    const named = tokens(message).some((w) => shopWords.has(w));
    const fits = (f: Faq) => {
      const about = tokens(f.question).filter((w) => shopWords.has(w));
      return !named || !about.length || about.some((w) => productWords.has(w));
    };
    if (r && r.score >= bar(rest.join(' ')) && fits(r.faq)) {
      // "can I return a gift card?": gift cards have their own rule, so ask which was meant.
      const other = index.rival(message, r.faq, need);
      if (other) return clarify(r.faq, other.faq);
      return faqAnswer(r.faq, index, s);
    }
    if (has(text, PRODUCT_WORDS)) return showProducts(false);
    // Asking something about a product that the knowledge base doesn't cover ("engraving"):
    // a product listing would read as "yes", so it's a "don't know".
    if (!top || top.score < need || !fits(top.faq)) unknownTopic = true;
  }

  // ---- FAQ
  // A follow-up ("what about express?", "and to Canada?") is read together with the previous topic.
  // It needs a follow-up cue, so an unrelated new question isn't bent into the last answer.
  let matches = faqs;
  if ((!top || top.score < need) && state.lastTopic && FOLLOW_UP.test(text)) {
    const prev = kb.faqs.find((f) => f.id === state.lastTopic);
    if (prev) matches = index.search(`${message} ${prev.question}`);
  }
  const [m1, m2] = matches;
  if (m1 && m1.score >= need && !unknownTopic) {
    // A one- or two-word follow-up ("what about express?" after Canada) is read with the previous
    // question too, so the general US answer isn't given for an international customer.
    const prevQ = kb.faqs.find((f) => f.id === state.lastTopic)?.question;
    const shortFollowUp = prevQ && FOLLOW_UP.test(text) && tokens(message).length <= 2;
    const r = index.rival(matches !== faqs || shortFollowUp ? `${message} ${prevQ}` : message, m1.faq, need);
    const second = r ?? (m2 && m2.score >= need && m2.score / m1.score >= CLOSE && m1.faq.id !== state.lastTopic ? m2 : undefined);
    if (second) return clarify(m1.faq, second.faq);
    return faqAnswer(m1.faq, index, s);
  }

  // ---- don't know
  const misses = state.misses + 1;
  const near = matches.slice(0, 2).map((m) => m.faq.question);
  return out(
    {
      text:
        misses >= 2
          ? 'I’m sorry, I still don’t have an answer for that. Would you like me to pass this to a person on our team?'
          : `I’m not sure about that one, and I’d rather not guess.${near.length ? ' Is it one of these?' : ' Could you put it another way?'}`,
      intent: 'fallback',
      suggestions: misses >= 2 ? ['Talk to a person', ...near.slice(0, 1)] : near.length ? [...near, 'Talk to a person'] : DEFAULT_SUGGESTIONS,
    },
    { misses },
  );
}

function faqAnswer(faq: Faq, index: FaqIndex, s: ConvState) {
  const related = index
    .search(faq.question + ' ' + faq.keywords.join(' '))
    .filter((m) => m.faq.id !== faq.id)
    .slice(0, 2)
    .map((m) => m.faq.question);
  return { reply: { text: faq.answer, intent: 'faq' as const, sources: [faq.id], suggestions: related }, state: { ...s, misses: 0, lastTopic: faq.id } };
}

function orderAnswer(kb: KnowledgeBase, number: string, email: string, s: ConvState) {
  const r = lookupOrder(kb, number, email);
  const reply: BotReply = r.ok
    ? { text: describeOrder(r.order), intent: 'order', sources: [], suggestions: r.order.status === 'delivered' ? ['Return policy', 'My item arrived damaged'] : ['Can I change or cancel my order?', 'Shipping costs'] }
    : {
        text: `I couldn’t find an order matching that number and email. Please check both against your confirmation email, or I can pass this to the team.`,
        intent: 'order',
        sources: [],
        suggestions: ['Try another order number', 'Talk to a person'],
      };
  return { reply, state: { ...s, misses: 0, pending: r.ok ? undefined : ({ kind: 'order-number' } as const) } };
}
