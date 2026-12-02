import { describe, expect, it } from 'vitest';
import { FaqIndex, newState, reply, type ConvState } from './engine.ts';
import { DEFAULT_KB as kb } from './kb.ts';
import { lookupOrder, searchProducts } from './tools.ts';
import { stem, tokens } from './text.ts';

const index = new FaqIndex(kb.faqs);

/** Play a whole conversation through the engine, like the chat widget does. */
function chat(...messages: string[]) {
  let state: ConvState = newState();
  return messages.map((m) => {
    const r = reply(kb, state, m, index);
    state = r.state;
    return r.reply;
  });
}

describe('answering from the knowledge base', () => {
  // Why: the bot is only useful if everyday wordings land on the right answer, not just the
  // exact FAQ title. These are phrasings real customers use.
  const cases: [string, string][] = [
    ['how long does delivery take', 'shipping-time'],
    ['is shipping free?', 'shipping-cost'],
    ['can I send it back', 'returns'],
    ['I want a refund', 'returns'],
    ['when will I get my money back', 'refund-time'],
    ['my mug arrived cracked', 'damaged'],
    ['do you ship to canada', 'international'],
    ['can i pay with paypal', 'payment'],
    ['is the mug dishwasher safe', 'care'],
    ['how do i wash napkins', 'linen-care'],
    ['can I change my address', 'change-order'],
    ['are you open on weekends', 'hours'],
    ['returns', 'returns'],
    ['how long do refunds take', 'refund-time'],
    ['do you deliver to germany', 'international'],
    ['the vase came chipped', 'damaged'],
    ['whats your phone number', 'contact'],
    ['i own a cafe, can i buy in bulk', 'wholesale'],
  ];
  it.each(cases)('“%s” → %s', (q, id) => {
    const [r] = chat(q);
    expect(r.intent).toBe('faq');
    expect(r.sources).toEqual([id]);
  });

  it('asks which one was meant when a short question fits two answers, then answers the pick', () => {
    // Why: guessing between "shipping cost" and "shipping time" is wrong half the time.
    const [ask, answer] = chat('shipping', 'How much is shipping?');
    expect(ask.intent).toBe('clarify');
    expect(ask.suggestions).toEqual(expect.arrayContaining(['How much is shipping?', 'How long does shipping take?']));
    expect(answer.sources).toEqual(['shipping-cost']);
  });

  it('reads a short follow-up in the light of the previous topic', () => {
    const [, follow] = chat('how much is shipping?', 'what about express?');
    expect(follow.sources).toEqual(['shipping-cost']);
  });

  it('does not bend an unrelated new question into the previous answer', () => {
    const [, other] = chat('how much is shipping?', 'do you do engraving?');
    expect(other.intent).toBe('fallback');
  });

  it('says it does not know instead of making something up, and offers a person after two misses', () => {
    // Why: a confident wrong answer about a refund or a delivery date costs more than "I don't know".
    const [first, second] = chat('what is the meaning of life', 'can you fix my bicycle');
    expect(first.intent).toBe('fallback');
    expect(first.text).toMatch(/not sure/);
    expect(second.suggestions).toContain('Talk to a person');
  });

  it('hands over to a person whenever asked', () => {
    const [r] = chat('can I talk to a real person please');
    expect(r.handoff).toBe(true);
  });
});

describe('orders', () => {
  it('asks for the order number, then the email, then gives the status', () => {
    const [askNo, askEmail, status] = chat('where is my order?', 'it is FW-10421', 'sam@example.com');
    expect(askNo.text).toMatch(/order number/);
    expect(askEmail.text).toMatch(/email/);
    expect(status.text).toMatch(/shipped with UPS/);
    expect(status.text).toContain('1Z999AA10123456784');
  });

  it('accepts everything in one message', () => {
    const [r] = chat('status of order 10433, my email is alex@example.com');
    expect(r.text).toMatch(/being prepared/);
  });

  it('never shows an order to someone with the wrong email, and says the same as for a wrong number', () => {
    // Why: order numbers are sequential; without the email check anyone could read anyone's address and items.
    const [, , wrongEmail] = chat('where is my order', 'FW-10421', 'attacker@example.com');
    const [, , wrongNumber] = chat('where is my order', 'FW-19999', 'sam@example.com');
    expect(wrongEmail.text).not.toMatch(/UPS|mug|1Z999/);
    expect(wrongEmail.text).toBe(wrongNumber.text);
    expect(lookupOrder(kb, 'FW-10421', 'attacker@example.com')).toEqual({ ok: false, reason: 'email-mismatch' });
  });

  it('keeps asking for the email instead of dropping the lookup', () => {
    const [, , again] = chat('track my parcel', 'FW-10388', 'I am not sure');
    expect(again.text).toMatch(/email/);
  });

  it('answers "can I cancel my order?" from the FAQ instead of asking for an order number', () => {
    // Why: the answer is the same for every order; asking for a number first is a pointless detour.
    for (const q of ['can I cancel my order?', 'can I change my order?']) expect(chat(q)[0].sources).toEqual(['change-order']);
  });

  it('still looks the order up when the customer asks where theirs is', () => {
    for (const q of ['has my order shipped yet?', 'my package hasn’t arrived']) expect(chat(q)[0].text).toMatch(/order number/);
  });

  it('answers a damage report instead of starting an order lookup', () => {
    // Why: "my order arrived damaged" mentions the order, but the customer needs to know what to do
    // about the damage; asking for an order number first sends them round in a circle.
    expect(chat('my order arrived damaged')[0].sources).toEqual(['damaged']);
  });

  it('does not treat a general shipping question as an order lookup', () => {
    const [r] = chat('how long does delivery take?');
    expect(r.intent).toBe('faq');
  });
});

describe('products', () => {
  it('finds products by name and category, with price and stock', () => {
    const [r] = chat('do you have candles?');
    expect(r.intent).toBe('product');
    expect(r.text).toMatch(/Beeswax taper candles, pair: \$18/);
  });

  it('tells customers when something is sold out or nearly gone', () => {
    expect(searchProducts(kb, 'serving bowl')[0].name).toBe('Serving bowl, large');
    const [r] = chat('how much is the serving bowl?');
    expect(r.text).toMatch(/sold out/);
  });

  it('answers the question about a product, not just the product name', () => {
    // Why: "can I return a mug?" is a returns question. Answering with the mug's price looks like
    // the bot didn't read the question, on the most common thing customers ask.
    const [r] = chat('can I return a mug?');
    expect(r.intent).toBe('faq');
    expect(r.sources).toEqual(['returns']);
  });

  it('does not answer an unknown service with a product listing', () => {
    // Why: "do you do engraving on the boards?" listing the board's price reads as "yes, we engrave".
    // The shop never said that, so the honest answer is "I don't know".
    const [r] = chat('do you do engraving on the boards?');
    expect(r.intent).toBe('fallback');
  });

  it('does not give care advice written for another material', () => {
    // Why: the stoneware answer says "dishwasher safe"; told about the olive wood board, that ruins it.
    for (const q of ['how do I clean the serving board', 'is the olive board food safe']) {
      const [r] = chat(q);
      expect(r.sources).not.toContain('care');
    }
    expect(chat('is the mug microwave safe')[0].sources).toEqual(['care']);
  });

  it('reads "do you sell X?" as asking for X, not as the wholesale question', () => {
    // Why: "do you sell candles?" used to get "We do. Shops and restaurants can apply for a wholesale
    // account", a confident answer to a question nobody asked.
    for (const [q, name] of [['do you sell candles?', /Beeswax taper candles/], ['do you sell gift cards?', /Gift card/]] as const) {
      const [r] = chat(q);
      expect(r.sources).not.toContain('wholesale');
      expect(r.text).toMatch(name);
    }
  });

  it('answers a policy question even when it starts like a product question', () => {
    expect(chat('do you sell mugs wholesale')[0].sources).toEqual(['wholesale']);
  });

  it('still shows products when the customer just names one', () => {
    expect(chat('olive wood board')[0].intent).toBe('product');
    expect(chat('tell me about the linen napkins')[0].intent).toBe('product');
    // The description answers these; "how long" must not turn into the shipping-time answer.
    expect(chat('how long do the candles burn')[0].text).toMatch(/8-hour burn/);
    expect(chat('is the olive board food safe')[0].text).toMatch(/food-safe oil finish/);
  });
});

describe('text matching', () => {
  it('treats plurals and -ing forms as the same word', () => {
    expect(stem('plates')).toBe('plate');
    expect(stem('shipping')).toBe('ship');
    expect(tokens('Do you have the candles?')).toEqual(['candle']);
  });
});

describe('the way customers actually type', () => {
  // Why: real chat messages have typos and leave things out. Each of these got "I'm not sure" or,
  // worse, a confident wrong answer before.
  const cases: [string, string][] = [
    ['can i retrun this', 'returns'],
    ['dishwaser safe?', 'care'],
    ['is it dishwasher safe', 'care'],
    ['what time do you close', 'hours'],
    ['are you open today', 'hours'],
  ];
  it.each(cases)('“%s” → %s', (q, id) => {
    const [r] = chat(q);
    expect(r.intent).toBe('faq');
    expect(r.sources).toEqual([id]);
  });

  it('never answers "what time do you close" with shipping times', () => {
    expect(chat('what time do you close')[0].sources).not.toContain('shipping-time');
  });

  it('tells someone who wants their money back how to start a return', () => {
    expect(chat('i want my money back')[0].text).toMatch(/fernwood\.example\/returns/);
    expect(chat('refund pls')[0].text).toMatch(/fernwood\.example\/returns/);
  });

  it('still keeps one product’s care advice away from another when the product is named', () => {
    // The wooden board must not be told it's dishwasher safe because stoneware is.
    const [r] = chat('is the olive wood board dishwasher safe');
    expect(r.sources).not.toContain('care');
  });

  it('only fixes slips of one letter, never turns a different word into a known one', () => {
    // "bicycle", "engraving" are simply not covered; a guess would be a made-up answer.
    expect(chat('can you fix my bicycle')[0].intent).toBe('fallback');
    expect(chat('do you do engraving?')[0].intent).toBe('fallback');
  });
});

describe('questions the built-in engine cannot read', () => {
  // Why: a shop owner trying the demo in Chinese saw "Sorry, I didn't catch that", which reads as
  // broken. The engine only reads English, so it should say that and offer a person instead.
  it('asks for English (and offers a person) when the message is in another script', () => {
    for (const q of ['運費多少？', '我可以退貨嗎', 'Сколько стоит доставка?', '送料はいくらですか']) {
      const [r] = chat(q);
      expect(r.text).toMatch(/English/);
      expect(r.suggestions).toContain('Talk to a person');
    }
  });
  it('still treats emoji-only or empty messages as "didn\'t catch that"', () => {
    expect(chat('👍')[0].text).toMatch(/didn’t catch/);
    expect(chat('???')[0].text).toMatch(/didn’t catch/);
  });
});

describe('reviewer findings, 2026-12-02', () => {
  // Why: a customer abroad who is told the US price or the US delivery time pays more or waits
  // longer than they were promised. Asking which was meant is safe; the US answer is not.
  it.each([
    'how much does shipping to the UK cost',
    'how long will it take to arrive in Japan',
    'is shipping free to Australia over $75?',
  ])('never gives the US-only shipping answer to “%s”', (q) => {
    const [r] = chat(q);
    expect(r.sources).toContain('international');
  });

  it('reads “what about express?” after Canada as an international question', () => {
    const [, r] = chat('do you ship to canada', 'what about express?');
    expect(r.sources).toContain('international');
    // …while the same follow-up after the US shipping question still gets the express price.
    expect(chat('how much is shipping?', 'what about express?')[1].sources).toEqual(['shipping-cost']);
  });

  it('does not say “Yes!” to a gift card above the limit, and never offers to refund a gift card', () => {
    expect(chat('can I get a $500 gift card?')[0].text).not.toMatch(/^Yes/);
    expect(chat('can I get a $500 gift card?')[0].text).toMatch(/\$25 to \$250/);
    expect(chat('can i return a gift card')[0].sources).toContain('gift');
  });

  it('lets a customer who was asked for an email move on to another question', () => {
    // Why: repeating "I need your email" to every new question traps the customer.
    const [, , r] = chat('where is my order', 'FW-10421', 'actually what is your return policy?');
    expect(r.sources).toEqual(['returns']);
    // A reply that is not a new question still gets asked for the email, with a way out.
    const [, , again] = chat('where is my order', 'FW-10421', 'hmm');
    expect(again.text).toMatch(/email/);
    expect(again.suggestions).toContain('Talk to a person');
  });

  it('does not take a zip code or a quantity for an order number', () => {
    for (const q of ['Do you ship to New York 10001?', 'Can I order 12000 napkins for my restaurant?']) expect(chat(q)[0].intent).not.toBe('order');
    // …but still reads bare digits when the message is clearly about an order.
    expect(chat('where is my order #10433? alex@example.com')[0].text).toMatch(/being prepared/);
  });

  it('finds the order when the email is written with punctuation around it', () => {
    for (const q of ['FW-10421 email:sam@example.com', 'order FW-10421 (sam@example.com)', '<sam@example.com> FW-10421', 'FW-10421, sam@example.com.']) {
      expect(chat(q)[0].text).toMatch(/has shipped/);
    }
  });

  it('does not list other products as if it had the one asked for', () => {
    for (const q of ['how much is the small serving bowl?', 'do you have the vase in blue?', 'do you sell linen aprons?']) {
      expect(chat(q)[0].text).toMatch(/not sure we have exactly that/);
    }
    expect(chat('do you sell candles?')[0].text).toMatch(/^Here’s what we have/);
  });
});
