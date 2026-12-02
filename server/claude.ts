// Live mode: Claude answers, grounded in the same knowledge base and the same order/product tools
// as the demo engine. Used only when ANTHROPIC_API_KEY (or another Anthropic credential) is set.
import Anthropic from '@anthropic-ai/sdk';
import type { BotReply } from '../src/lib/engine.ts';
import type { KnowledgeBase } from '../src/lib/kb.ts';
import { describeOrder, describeProducts, lookupOrder, searchProducts } from '../src/lib/tools.ts';

export interface ChatTurn {
  role: 'user' | 'bot';
  text: string;
}

const MODEL = process.env.CLAUDE_MODEL ?? 'claude-opus-5-5';
const MAX_TOOL_ROUNDS = 4;
/** Order lookups per customer message: enough for someone with two orders, too few to sweep order numbers. */
const MAX_LOOKUPS = 2;

/** Everything the bot may rely on. Stable text, so it is cached across requests. */
export function systemPrompt(kb: KnowledgeBase): string {
  const faqs = kb.faqs.map((f) => `Q: ${f.question}\nA: ${f.answer}`).join('\n\n');
  const products = kb.products.map((p) => `- ${p.name} (${p.category}): $${p.price}, ${p.stock === 0 ? 'sold out' : `${p.stock} in stock`}. ${p.description}`).join('\n');
  return `You are ${kb.store.botName}, the customer support assistant for ${kb.store.name} (${kb.store.tagline}), chatting with a customer on the shop's website or a messaging app.

How to answer:
- Answer only from the store information below and the results of your tools. If the answer isn't there, say you don't know and offer to pass the conversation to the team. Never invent policies, prices, dates or order details.
- For anything about a specific order, use lookup_order. It needs both the order number and the email used for the order; ask for whichever is missing. Never reveal order details any other way.
- Use search_products for product, price and stock questions not covered below.
- If the customer asks for a person, is upset, or the issue needs a human decision (exceptions to policy, complaints, payment problems), call handoff_to_human with a one-line summary, then tell them the team will reply by email during ${kb.store.hours}. If they haven't given an email address in this conversation, ask for it so the team can reach them.
- If the store information and your tools don't answer the question, call note_unanswered with the question (so staff can add the answer), then say you don't know.
- Keep replies short and friendly: 1 to 3 sentences, plain text, no markdown headings. Use "•" bullets only for lists of products. Reply in the customer's language.

Store: ${kb.store.name}. Support hours: ${kb.store.hours}. Email: ${kb.store.email}.

Frequently asked questions:
${faqs}

Products:
${products}`;
}

const tools: Anthropic.Beta.BetaTool[] = [
  {
    name: 'lookup_order',
    description: 'Look up the status of one order. Requires the order number (like FW-10421) and the email address the order was placed with. Returns status, items, carrier, tracking and expected delivery, or a not-found message.',
    input_schema: {
      type: 'object',
      properties: { order_number: { type: 'string' }, email: { type: 'string' } },
      required: ['order_number', 'email'],
      additionalProperties: false,
    },
    strict: true,
    eager_input_streaming: true,
  },
  {
    name: 'search_products',
    description: 'Search the product catalogue by keywords. Returns matching products with price, stock and a short description.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    strict: true,
    eager_input_streaming: true,
  },
  {
    name: 'note_unanswered',
    description: 'Record a customer question that the store information and tools do not answer, so staff can add the answer. Call it before saying you don’t know.',
    input_schema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'], additionalProperties: false },
    strict: true,
    eager_input_streaming: true,
  },
  {
    name: 'handoff_to_human',
    description: 'Pass this conversation to the human support team. Use when the customer asks for a person or the issue needs a human decision.',
    input_schema: { type: 'object', properties: { summary: { type: 'string', description: 'One line: what the customer needs.' } }, required: ['summary'], additionalProperties: false },
    strict: true,
    eager_input_streaming: true,
  },
];

const str = (v: unknown) => (typeof v === 'string' ? v : null);

/** Run one tool call. Inputs are checked by hand because streamed tool inputs aren't validated by the API. */
interface Effects {
  handoff?: string;
  unanswered?: boolean;
  lookups: number;
}

function runTool(kb: KnowledgeBase, name: string, input: unknown, effects: Effects): { content: string; isError?: boolean } {
  const i = (input ?? {}) as Record<string, unknown>;
  if (name === 'lookup_order') {
    const number = str(i.order_number);
    const email = str(i.email);
    if (!number || !email) return { content: 'order_number and email are both required', isError: true };
    // Knowing someone's email must not let a customer try order number after order number in one message.
    if (++effects.lookups > MAX_LOOKUPS) return { content: `Only ${MAX_LOOKUPS} order lookups per message. Ask the customer to confirm the exact order number.`, isError: true };
    const r = lookupOrder(kb, number, email);
    return { content: r.ok ? describeOrder(r.order) : 'No order matches that number and email. Ask the customer to check both against their confirmation email.' };
  }
  if (name === 'search_products') {
    const q = str(i.query);
    if (!q) return { content: 'query is required', isError: true };
    const found = searchProducts(kb, q, 6);
    return { content: found.length ? describeProducts(found) : 'No matching products.' };
  }
  if (name === 'note_unanswered') {
    effects.unanswered = true;
    return { content: 'Noted for the team.' };
  }
  if (name === 'handoff_to_human') {
    effects.handoff = str(i.summary) ?? 'Customer asked for a person';
    return { content: 'Handed off. The team will follow up by email.' };
  }
  return { content: `Unknown tool ${name}`, isError: true };
}

export function claudeAvailable(): boolean {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

/**
 * One customer turn: streams text through onDelta and resolves with the finished reply.
 * The conversation history comes from the caller (widget, LINE or Discord), newest last.
 */
export async function claudeReply(
  kb: KnowledgeBase,
  history: ChatTurn[],
  onDelta: (text: string) => void,
  // One quick retry and a short time limit: a customer waiting in a chat can't wait minutes, and the
  // caller falls back to the built-in engine when this fails.
  client = new Anthropic({ maxRetries: 1, timeout: 20_000 }),
  signal?: AbortSignal,
): Promise<BotReply> {
  const messages: Anthropic.Beta.BetaMessageParam[] = history.slice(-20).map((t) => ({ role: t.role === 'user' ? 'user' : 'assistant', content: t.text }));
  while (messages.length && messages[0].role !== 'user') messages.shift(); // the API needs a user turn first
  const effects: Effects = { lookups: 0 };
  let text = '';
  /** What the customer has already seen: a retried round repeats it, and it must not appear twice. */
  let sent = '';
  let jsonRetries = 0;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 4096,
      // Chat replies are short and routine: low effort keeps them fast.
      output_config: { effort: 'low' },
      // If a safety classifier declines, the API retries on a suitable model inside the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [{ type: 'text', text: systemPrompt(kb), cache_control: { type: 'ephemeral' } }],
      tools,
      messages,
    }, { signal });
    const roundStart = text;
    stream.on('text', (delta) => {
      text += delta;
      if (text.length > sent.length && text.startsWith(sent)) {
        onDelta(text.slice(sent.length));
        sent = text;
      }
    });

    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await stream.finalMessage();
      jsonRetries = 0;
    } catch (err) {
      // An unparseable streamed tool input or a dropped connection: try the turn again once or twice.
      if (err instanceof Anthropic.APIError || signal?.aborted || jsonRetries++ >= 2) throw err;
      text = roundStart;
      continue;
    }

    if (message.stop_reason === 'refusal') {
      const sorry = 'I’m not able to help with that here, but I’ve passed your message to our team.';
      onDelta(sorry);
      return { text: text + sorry, intent: 'handoff', suggestions: [], sources: [], handoff: true };
    }
    const calls = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (!calls.length || message.stop_reason === 'end_turn') break;
    if (message.stop_reason === 'max_tokens') break; // never run a tool on a cut-off input

    messages.push({ role: 'assistant', content: message.content });
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = calls.map((c) => {
      const r = runTool(kb, c.name, c.input, effects);
      return { type: 'tool_result', tool_use_id: c.id, content: r.content, is_error: r.isError };
    });
    messages.push({ role: 'user', content: results });
  }

  return {
    text: text.trim() || 'Sorry, something went wrong on my side. Could you ask that again?',
    // "fallback" is what the staff dashboard lists under "questions the bot couldn't answer".
    intent: effects.handoff ? 'handoff' : effects.unanswered ? 'fallback' : 'faq',
    suggestions: [],
    sources: [],
    handoff: !!effects.handoff,
  };
}
