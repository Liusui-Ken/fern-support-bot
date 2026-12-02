# Fern · AI customer support assistant

**A support chatbot for an online shop that answers from the shop's own knowledge, looks up orders, hands over to a person, and works on the website, LINE and Discord.** Staff get a dashboard with conversations, the questions the bot couldn't answer, and a knowledge-base editor.

**[▶ Live demo](https://liusui-ken.github.io/fern-support-bot/)** · [staff dashboard](https://liusui-ken.github.io/fern-support-bot/#/admin) (password `demo`)

![Chat on the shop website](docs/screenshot-chat.png)

> Fernwood Home is a fictional shop. The live demo runs in your browser with the built-in answer engine (labelled **Demo mode**). Connect Claude with one environment variable on the included server.

## What it does

- **Answers from your knowledge base only.** With Claude connected, Claude replies using your FAQs, products and two tools; without it, a built-in retrieval engine (BM25) answers from the same FAQs. Neither invents policies or order details.
- **Order lookup with privacy:** asks for the order number, then the email used for the order, and only shows the status when both match.
- **Asks when unsure:** "shipping" → "Do you mean how much it costs, or how long it takes?"; understands follow-ups ("what about express?").
- **Says "I don't know" and offers a person** instead of guessing; hands over on request.
- **Product questions** with price and stock ("only 7 left", "sold out").
- Streaming replies, quick-reply buttons, typing indicator, helpful/not-helpful rating, mobile full-screen chat, light and dark themes.

## Staff dashboard (`#/admin`, demo password `demo`)

![Overview](docs/screenshot-overview.png)

- **Overview:** conversations by channel, share answered by the bot, hand-offs, helpful rating, most asked questions, and **questions the bot couldn't answer**, each with an "Add answer" button.
- **Conversations:** every chat from every channel, showing which FAQ each answer came from.
- **Knowledge base:** edit FAQs and test a question against your unsaved edits, with match scores.
- **Install & channels:** the one-line embed code and LINE / Discord setup.

| Knowledge base | Dark mode | Phone |
|---|---|---|
| ![Knowledge base](docs/screenshot-knowledge-base.png) | ![Dark](docs/screenshot-dark.png) | ![Phone](docs/screenshot-mobile.png) |

## Channels

- **Any website:** `<script src="https://YOUR-HOST/embed.js" async></script>`. The chat runs in an isolated iframe and resizes itself.
- **LINE:** Messaging API webhook with signature verification and quick-reply buttons.
- **Discord:** `/ask` slash command via the interactions endpoint, with Ed25519 signature verification.

## Run it

```bash
npm install
npm run dev            # browser-only demo at http://localhost:5173
npm test               # 52 tests
```

### Server (Claude, LINE, Discord)

```bash
npm run build:server
ADMIN_PASSWORD='long-password' ANTHROPIC_API_KEY=sk-ant-... npm run server   # http://localhost:8788
```

| Variable | Meaning |
|---|---|
| `ANTHROPIC_API_KEY` | Connects Claude. Without it the built-in engine answers. |
| `CLAUDE_MODEL` | Default `claude-opus-5-5`. |
| `BOT_MODE` | `auto` (default), `claude` or `local`. |
| `LINE_CHANNEL_SECRET`, `LINE_ACCESS_TOKEN` | LINE channel; webhook `/webhooks/line`. |
| `DISCORD_PUBLIC_KEY` | Discord app; endpoint `/webhooks/discord`. Run `npm run discord:register` once with `DISCORD_APP_ID` and `DISCORD_BOT_TOKEN`. |
| `ADMIN_PASSWORD`, `TOKEN_SECRET`, `DATA_DIR`, `PORT`, `CORS_ORIGIN` | Dashboard login and storage. |
| `TRUST_PROXY` | Set to `1` behind a hosting proxy or load balancer, so rate limits apply per visitor. Only when the server can't be reached directly (hosts like Railway, Render and Fly only route through their proxy): otherwise a caller can fake the header and get around the password-guessing limit. |

How live mode works: the Messages API with a cached system prompt built from the knowledge base, three tools (`lookup_order`, `search_products`, `handoff_to_human`), low effort for fast chat replies, server-side refusal fallback, streamed to the widget. If the AI service fails, the built-in engine answers so customers are never left without a reply.

## Tests

52 tests, each stating why it matters: everyday phrasings land on the right answer, questions *about* a product answered as such ("can I return a mug?" → returns, "do you sell candles?" → the candles, never another material's care advice), "can I cancel my order?" answered without an order lookup, clarifying questions, no bending of unrelated questions into the last topic, "I don't know" over guessing, the order email check (also inside the Claude tool loop, with a scripted API stand-in), no order data in the model's instructions, LINE and Discord signature checks, streaming and conversation memory, the staff password, and the fallback when the AI service is down.

## Tech

React 19 + TypeScript + Vite; Node.js built-ins on the server; `@anthropic-ai/sdk`. Data is two JSON files (swap for a database when needed).
