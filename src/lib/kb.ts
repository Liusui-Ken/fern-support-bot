// The store's knowledge: what the bot is allowed to say. Staff edit the FAQs in the admin screen;
// products and orders stand in for the shop's real catalogue and order system.

export interface Faq {
  id: string;
  question: string;
  answer: string;
  /** Extra words people use for this topic, to help matching ("refund", "send back"). */
  keywords: string[];
}

export interface Product {
  id: string;
  name: string;
  category: string;
  price: number;
  stock: number;
  description: string;
}

export interface Order {
  number: string;
  email: string;
  status: 'processing' | 'shipped' | 'delivered' | 'cancelled';
  placed: string;
  items: string[];
  carrier?: string;
  tracking?: string;
  eta?: string;
}

export interface Store {
  name: string;
  botName: string;
  tagline: string;
  hours: string;
  email: string;
  greeting: string;
}

export interface KnowledgeBase {
  store: Store;
  faqs: Faq[];
  products: Product[];
  orders: Order[];
}

export const DEFAULT_KB: KnowledgeBase = {
  store: {
    name: 'Fernwood Home',
    botName: 'Fern',
    tagline: 'Handmade homeware, shipped from Portland',
    hours: 'Monday to Friday, 9am to 6pm Pacific',
    email: 'help@fernwood.example',
    greeting: 'Hi! I’m Fern, the Fernwood Home assistant. I can help with orders, shipping, returns and our products. What can I do for you?',
  },
  faqs: [
    {
      id: 'shipping-time',
      question: 'How long does shipping take?',
      answer: 'Orders ship within 1–2 business days. Standard delivery in the US takes 3–5 business days after that; Express takes 1–2. You’ll get a tracking link by email as soon as your order ships.',
      // Not 'how long' / 'when will': every kind of question starts that way ("how long do refunds take").
      keywords: ['delivery', 'arrive', 'delivery time', 'days', 'ship time', 'dispatch'],
    },
    {
      id: 'shipping-cost',
      question: 'How much is shipping?',
      answer: 'Standard shipping is free on orders over $75, otherwise it’s $6.95. Express shipping is $14.95 on any order.',
      keywords: ['shipping cost', 'shipping fee', 'free shipping', 'postage', 'delivery charge', 'express'],
    },
    {
      id: 'international',
      question: 'Do you ship internationally?',
      answer: 'Yes, we ship to Canada, the UK, the EU, Australia and Japan. International delivery takes 7–14 business days and costs are shown at checkout. Import duties may be charged by your country on delivery.',
      keywords: ['international', 'overseas', 'canada', 'uk', 'europe', 'germany', 'australia', 'japan', 'abroad', 'customs', 'duties'],
    },
    {
      id: 'returns',
      question: 'What is your return policy?',
      answer: 'You can return unused items within 30 days of delivery for a full refund. Start a return at fernwood.example/returns with your order number. Return shipping is free in the US. Sale items and personalised pieces can’t be returned.',
      keywords: ['return', 'send back', 'send it back', 'want a refund', 'get a refund', 'want my money back', 'exchange', '30 days', 'unwanted', 'change my mind'],
    },
    {
      id: 'refund-time',
      question: 'When will I get my refund?',
      answer: 'Refunds go back to your original payment method within 5 business days of the return reaching us. You’ll get an email when it’s processed. To start a return, go to fernwood.example/returns with your order number.',
      keywords: ['refund', 'money back', 'refund status', 'credited', 'when will i get', 'how long refund', 'refunds take', 'refund take'],
    },
    {
      id: 'damaged',
      question: 'My item arrived damaged. What should I do?',
      answer: 'I’m sorry about that! Please send a photo of the damage and your order number to help@fernwood.example within 7 days of delivery, and we’ll send a replacement or a full refund, whichever you prefer. You don’t need to send the broken item back.',
      keywords: ['damaged', 'broken', 'cracked', 'chipped', 'defective', 'faulty', 'arrived broken', 'came broken', 'came chipped', 'came damaged', 'wrong item'],
    },
    {
      id: 'change-order',
      question: 'Can I change or cancel my order?',
      answer: 'Yes, as long as it hasn’t shipped yet. Orders usually ship within 1–2 business days, so contact us as soon as possible at help@fernwood.example with your order number. Once shipped, you can return it instead.',
      keywords: ['cancel', 'change order', 'modify', 'edit order', 'wrong address', 'update address'],
    },
    {
      id: 'payment',
      question: 'Which payment methods do you accept?',
      answer: 'We accept Visa, Mastercard, American Express, PayPal, Apple Pay and Google Pay. You can also split your purchase into 4 interest-free payments at checkout.',
      keywords: ['pay', 'payment', 'credit card', 'paypal', 'apple pay', 'installments', 'klarna'],
    },
    {
      id: 'care',
      question: 'How do I care for stoneware?',
      answer: 'Our stoneware is dishwasher, microwave and oven safe up to 450°F. Avoid sudden temperature changes (like a hot dish into cold water) to prevent cracking. Hand washing keeps the glaze looking new for longer.',
      keywords: ['dishwasher', 'microwave', 'oven', 'clean', 'wash', 'care', 'stoneware', 'ceramic', 'safe'],
    },
    {
      id: 'linen-care',
      question: 'How do I wash linen?',
      answer: 'Machine wash our linen at 40°C (104°F) on a gentle cycle with mild detergent, and tumble dry low or line dry. It gets softer with every wash. Avoid bleach.',
      keywords: ['linen', 'wash linen', 'napkin', 'tablecloth', 'shrink', 'iron'],
    },
    {
      id: 'gift',
      question: 'Do you offer gift wrapping and gift cards?',
      // No "Yes!" up front: it would also be read as the answer to "can I get a $500 gift card?".
      answer: 'Gift wrapping is $5 at checkout, with a handwritten note, and we never put prices in gift parcels. Gift cards come in any amount from $25 to $250, are delivered by email, and can’t be returned or exchanged for cash.',
      keywords: ['gift', 'wrap', 'wrapping', 'present', 'gift card', 'voucher', 'note'],
    },
    {
      id: 'wholesale',
      question: 'Do you sell wholesale?',
      answer: 'We do. Shops and restaurants can apply for a wholesale account at fernwood.example/wholesale; we reply within 3 business days.',
      keywords: ['wholesale', 'bulk', 'buy in bulk', 'business', 'restaurant', 'cafe', 'trade', 'large order'],
    },
    {
      id: 'hours',
      question: 'When is your team available?',
      answer: 'Our customer team works Monday to Friday, 9am to 6pm Pacific. I’m here around the clock, and messages sent over the weekend are answered first thing Monday.',
      keywords: ['open', 'open today', 'opening hours', 'what time', 'close', 'closed', 'hours', 'today', 'weekend', 'saturday', 'sunday', 'holiday', 'available'],
    },
    {
      id: 'contact',
      question: 'How can I contact a person?',
      answer: 'Our team is available Monday to Friday, 9am to 6pm Pacific, at help@fernwood.example. I can also pass this conversation to them right now if you like.',
      keywords: ['human', 'person', 'agent', 'talk to someone', 'staff', 'support team', 'phone', 'phone number', 'call', 'reach', 'reach you', 'contact you'],
    },
  ],
  products: [
    { id: 'p1', name: 'Speckled stoneware mug', category: 'Tableware', price: 28, stock: 42, description: '350 ml, hand-thrown, oatmeal speckle glaze.' },
    { id: 'p2', name: 'Stoneware dinner plate', category: 'Tableware', price: 34, stock: 18, description: '27 cm, matte charcoal or oatmeal.' },
    { id: 'p3', name: 'Serving bowl, large', category: 'Tableware', price: 62, stock: 0, description: '28 cm, oatmeal speckle. Back in stock mid-December.' },
    { id: 'p4', name: 'Linen napkins, set of 4', category: 'Linen', price: 38, stock: 55, description: 'Stonewashed European flax, in sage, clay or natural.' },
    { id: 'p5', name: 'Linen tablecloth', category: 'Linen', price: 96, stock: 9, description: '150 x 250 cm, stonewashed, natural.' },
    { id: 'p6', name: 'Beeswax taper candles, pair', category: 'Candles', price: 18, stock: 120, description: 'Pure beeswax, 25 cm, 8-hour burn each.' },
    { id: 'p7', name: 'Soy candle, cedar & fig', category: 'Candles', price: 32, stock: 31, description: '220 g, cotton wick, about 45 hours.' },
    { id: 'p8', name: 'Olive wood serving board', category: 'Kitchen', price: 54, stock: 12, description: '40 cm, each grain unique, food-safe oil finish.' },
    { id: 'p9', name: 'Ceramic vase, ribbed', category: 'Decor', price: 46, stock: 7, description: '22 cm, glazed inside so it holds water.' },
    { id: 'p10', name: 'Gift card', category: 'Gifts', price: 50, stock: 999, description: 'Any amount from $25 to $250, delivered by email.' },
  ],
  orders: [
    { number: 'FW-10421', email: 'sam@example.com', status: 'shipped', placed: '2026-11-25', items: ['Speckled stoneware mug x2', 'Linen napkins, set of 4'], carrier: 'UPS', tracking: '1Z999AA10123456784', eta: 'Thursday, December 3' },
    { number: 'FW-10433', email: 'alex@example.com', status: 'processing', placed: '2026-11-28', items: ['Linen tablecloth'], eta: 'ships by Tuesday, December 1' },
    { number: 'FW-10388', email: 'jo@example.com', status: 'delivered', placed: '2026-11-14', items: ['Olive wood serving board', 'Beeswax taper candles, pair'], carrier: 'USPS', tracking: '9400111899223197428490' },
    { number: 'FW-10401', email: 'kim@example.com', status: 'cancelled', placed: '2026-11-19', items: ['Serving bowl, large'] },
  ],
};
