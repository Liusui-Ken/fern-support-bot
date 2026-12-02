import { useCallback, useEffect, useMemo, useState } from 'react';
import { backend, type Config } from '../backend.ts';
import { Icon, Leaf } from '../components/Icons.tsx';
import { FaqIndex, newState, reply } from '../lib/engine.ts';
import type { Faq, KnowledgeBase } from '../lib/kb.ts';
import { stats, type Conversation } from '../lib/log.ts';
import { errText, timeAgo, useTheme } from '../util.ts';

type Tab = 'overview' | 'inbox' | 'kb' | 'install';
const TABS: [Tab, string][] = [
  ['overview', 'Overview'],
  ['inbox', 'Conversations'],
  ['kb', 'Knowledge base'],
  ['install', 'Install & channels'],
];
const pct = (x: number) => `${Math.round(x * 100)}%`;
const CHANNEL: Record<string, string> = { web: 'Website', line: 'LINE', discord: 'Discord' };

export function Admin() {
  const [authed, setAuthed] = useState(backend.isAdmin());
  if (!authed) return <Login onIn={() => setAuthed(true)} />;
  return <Desk onOut={() => (backend.logout(), setAuthed(false))} />;
}

function Login({ onIn }: { onIn: () => void }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="wrap">
      <form
        className="card login"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          try {
            await backend.login(pw);
            onIn();
          } catch (err) {
            setError(errText(err));
          }
        }}
      >
        <a className="logo" href="#/">
          <Leaf size={22} color="var(--accent)" /> Fernwood Home
        </a>
        <h1 style={{ fontSize: 24 }}>Support dashboard</h1>
        <label className="field">
          <span>Password</span>
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        </label>
        {error && <div className="banner error">{error}</div>}
        <button className="btn primary" disabled={!pw}>
          Sign in
        </button>
        <div className="banner info small">
          Demo password: <b>demo</b>. Chat with the assistant on the shop page first, and your conversation shows up here.
        </div>
      </form>
    </div>
  );
}

function Desk({ onOut }: { onOut: () => void }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [config, setConfig] = useState<Config | null>(null);
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [kb, setKb] = useState<KnowledgeBase | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newFaq, setNewFaq] = useState<string | null>(null);
  const [aiError, setAiError] = useState<{ at: string; message: string } | null>(null);
  const { dark, toggle } = useTheme();
  const clearPrefill = useCallback(() => setNewFaq(null), []);

  const load = useCallback(async () => {
    try {
      const [c, list, k] = await Promise.all([backend.config(), backend.conversations(), backend.kb()]);
      setConfig(c);
      setConvs(list.sort((a, b) => (a.updated < b.updated ? 1 : -1)));
      setKb(k);
      if (backend.status) setAiError((await backend.status()).aiError);
    } catch (e) {
      if (!backend.isAdmin()) onOut();
      setError(errText(e));
    }
  }, [onOut]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  return (
    <div>
      <header className="admin-top">
        <a className="logo" href="#/">
          <Leaf size={20} color="var(--accent)" /> Fern <small>Support</small>
        </a>
        <nav className="seg" aria-label="Sections">
          {TABS.map(([t, l]) => (
            <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
              {l}
            </button>
          ))}
        </nav>
        <div className="grow" />
        {config && <span className={`tag ${config.mode === 'claude' ? 'accent' : ''}`}>{config.mode === 'claude' ? 'Answers: Claude' : config.mode === 'demo' ? 'Demo mode' : 'Answers: built-in engine'}</span>}
        <button className="btn" onClick={() => void load()}>
          Refresh
        </button>
        <button className="icon-btn" onClick={toggle} aria-label={dark ? 'Light mode' : 'Dark mode'}>
          <Icon name={dark ? 'sun' : 'moon'} />
        </button>
        <button className="icon-btn" onClick={onOut} aria-label="Sign out">
          <Icon name="logout" />
        </button>
      </header>
      <main className="admin-main">
        {error && <div className="banner error">{error}</div>}
        {aiError && (
          <div className="banner error">
            Claude isn’t answering ({aiError.message}, {new Date(aiError.at).toLocaleString()}), so customers are getting the built-in engine’s answers, in English only. Check the API key and the credit balance in your Anthropic account.
          </div>
        )}
        {kb && tab === 'overview' && <Overview convs={convs} kb={kb} onAddFaq={(q) => (setNewFaq(q), setTab('kb'))} onOpen={() => setTab('inbox')} />}
        {tab === 'inbox' && <Inbox convs={convs} kb={kb} />}
        {kb && tab === 'kb' && <KbEditor kb={kb} onSaved={setKb} prefill={newFaq} onPrefillUsed={clearPrefill} />}
        {config && tab === 'install' && <Install config={config} />}
      </main>
    </div>
  );
}

function Overview({ convs, kb, onAddFaq, onOpen }: { convs: Conversation[]; kb: KnowledgeBase; onAddFaq: (q: string) => void; onOpen: () => void }) {
  const s = useMemo(() => stats(convs, kb), [convs, kb]);
  const maxFaq = Math.max(1, ...s.topFaqs.map((f) => f.count));
  return (
    <>
      <div className="kpis">
        <div className="card kpi">
          <span>Conversations</span>
          <b>{s.conversations}</b>
          <small>
            {Object.entries(s.byChannel)
              .filter(([, n]) => n)
              .map(([c, n]) => `${CHANNEL[c]} ${n}`)
              .join(' · ')}
          </small>
        </div>
        <div className="card kpi">
          <span>Customer messages</span>
          <b>{s.messages}</b>
          <small>{s.conversations ? (s.messages / s.conversations).toFixed(1) : 0} per conversation</small>
        </div>
        <div className="card kpi">
          <span>Answered by the bot</span>
          <b>{pct(s.answeredRate)}</b>
          <small>without a person</small>
        </div>
        <div className="card kpi">
          <span>Passed to the team</span>
          <b>{s.handoffs}</b>
          <small>{s.conversations ? pct(s.handoffs / s.conversations) : '0%'} of conversations</small>
        </div>
        <div className="card kpi">
          <span>Rated helpful</span>
          <b>{s.rated ? pct(s.helpfulRate) : '—'}</b>
          <small>{s.rated} ratings</small>
        </div>
      </div>
      <div className="two">
        <section className="card panel">
          <h2>Most asked</h2>
          <div className="bars">
            {s.topFaqs.map((f) => (
              <div className="bar-row" key={f.id}>
                <span>{f.question}</span>
                <b>{f.count}</b>
                <span className="track">
                  <i style={{ width: `${(f.count / maxFaq) * 100}%` }} />
                </span>
              </div>
            ))}
            {!s.topFaqs.length && <p className="muted small">No answered questions yet.</p>}
          </div>
        </section>
        <section className="card panel">
          <h2>Questions the bot couldn’t answer</h2>
          <p className="small muted" style={{ marginTop: -6 }}>
            Each one is a gap in the knowledge base. Add the answer once and the bot handles it from then on.
          </p>
          <div className="list">
            {s.unanswered.map((u, i) => (
              <div className="list-item" key={i}>
                <span style={{ flex: 1 }}>“{u.text}”</span>
                <span className="small muted">{timeAgo(u.at)}</span>
                <button className="btn" onClick={() => onAddFaq(u.text)}>
                  <Icon name="plus" size={14} /> Add answer
                </button>
              </div>
            ))}
            {!s.unanswered.length && <p className="muted small">Nothing unanswered. 🎉</p>}
          </div>
          <button className="btn" style={{ marginTop: 10 }} onClick={onOpen}>
            Read conversations
          </button>
        </section>
      </div>
    </>
  );
}

function Inbox({ convs, kb }: { convs: Conversation[]; kb: KnowledgeBase | null }) {
  const [sel, setSel] = useState<string | null>(convs[0]?.id ?? null);
  const [filter, setFilter] = useState<'all' | 'handoff' | 'unanswered'>('all');
  const shown = convs.filter((c) => filter === 'all' || (filter === 'handoff' ? c.handoff : c.messages.some((m) => m.intent === 'fallback')));
  const c = convs.find((x) => x.id === sel);
  const q = (id: string) => kb?.faqs.find((f) => f.id === id)?.question ?? id;
  return (
    <div className="inbox">
      <section className="card" style={{ overflow: 'hidden' }}>
        <div style={{ padding: 10, borderBottom: '1px solid var(--border)' }}>
          <div className="seg" role="group" aria-label="Filter">
            {(['all', 'handoff', 'unanswered'] as const).map((f) => (
              <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {f === 'all' ? 'All' : f === 'handoff' ? 'Needs a person' : 'Unanswered'}
              </button>
            ))}
          </div>
        </div>
        <div style={{ maxHeight: 'calc(100vh - 190px)', overflowY: 'auto' }}>
          {shown.map((x) => (
            <button key={x.id} className="conv" aria-current={x.id === sel} onClick={() => setSel(x.id)}>
              <span className="first">{x.messages.find((m) => m.role === 'user')?.text ?? '(empty)'}</span>
              <span className="meta">
                <span className="tag">{CHANNEL[x.channel]}</span>
                {x.handoff && <span className="tag bad">Needs a person</span>}
                {x.rating && <span>{x.rating === 'up' ? '👍' : '👎'}</span>}
                <span style={{ marginLeft: 'auto' }}>{timeAgo(x.updated)}</span>
              </span>
            </button>
          ))}
          {!shown.length && <p className="muted small" style={{ padding: 12 }}>No conversations.</p>}
        </div>
      </section>
      <section className="card transcript" aria-label="Transcript">
        {!c && <p className="muted">Pick a conversation.</p>}
        {c && (
          <>
            <div className="small muted">
              {CHANNEL[c.channel]} · started {new Date(c.started).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })} · {c.messages.length} messages
            </div>
            {c.messages.map((m, i) => (
              <div key={i}>
                <div className={`row ${m.role}`}>
                  {m.role === 'bot' && (
                    <span className="mini">
                      <Leaf size={14} />
                    </span>
                  )}
                  <div className="bubble">{m.text}</div>
                </div>
                {m.role === 'bot' && m.intent && (
                  <div className="why">
                    {m.intent === 'faq' && m.sources?.length ? `Answered from: ${m.sources.map(q).join(', ')}` : m.intent === 'fallback' ? 'Not in the knowledge base' : m.intent === 'handoff' ? 'Passed to the team' : m.intent}
                  </div>
                )}
              </div>
            ))}
          </>
        )}
      </section>
    </div>
  );
}

function KbEditor({ kb, onSaved, prefill, onPrefillUsed }: { kb: KnowledgeBase; onSaved: (kb: KnowledgeBase) => void; prefill: string | null; onPrefillUsed: () => void }) {
  // Arriving from "Add answer" on the overview starts a new FAQ with that question.
  const [faqs, setFaqs] = useState<Faq[]>(() => (prefill !== null ? [...kb.faqs, { id: '', question: prefill, answer: '', keywords: [] }] : kb.faqs));
  const [sel, setSel] = useState(prefill !== null ? kb.faqs.length : 0);
  useEffect(() => {
    if (prefill !== null) onPrefillUsed();
  }, [prefill, onPrefillUsed]);
  const [search, setSearch] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [test, setTest] = useState('');
  const dirty = JSON.stringify(faqs) !== JSON.stringify(kb.faqs);

  const f = faqs[sel];
  const set = (patch: Partial<Faq>) => setFaqs(faqs.map((x, i) => (i === sel ? { ...x, ...patch } : x)));
  const testKb = useMemo(() => ({ ...kb, faqs: faqs.filter((x) => x.question && x.answer) }), [kb, faqs]);
  const index = useMemo(() => new FaqIndex(testKb.faqs), [testKb]);
  const tried = test.trim() ? reply(testKb, newState(), test, index).reply : null;
  const matches = test.trim() ? index.search(test).slice(0, 3) : [];
  const visible = faqs.map((x, i) => [x, i] as const).filter(([x]) => !search || (x.question + x.answer + x.keywords.join(' ')).toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="faq-grid">
      <section className="card" style={{ overflow: 'hidden' }}>
        <div className="actions" style={{ padding: 10, borderBottom: '1px solid var(--border)' }}>
          <input className="input" style={{ flex: 1 }} type="search" placeholder={`Search ${faqs.length} answers…`} value={search} onChange={(e) => setSearch(e.target.value)} />
          <button className="btn" onClick={() => (setFaqs([...faqs, { id: '', question: 'New question', answer: '', keywords: [] }]), setSel(faqs.length))}>
            <Icon name="plus" size={14} /> New
          </button>
        </div>
        <div style={{ maxHeight: 'calc(100vh - 190px)', overflowY: 'auto' }}>
          {visible.map(([x, i]) => (
            <button key={i} className="faq-item" aria-current={i === sel} onClick={() => setSel(i)}>
              {x.question || '(no question)'}
              <small>{x.answer || 'No answer yet'}</small>
            </button>
          ))}
        </div>
      </section>
      <div className="stack">
        {f && (
          <section className="card panel stack">
            <label className="field">
              <span>Question customers ask</span>
              <input value={f.question} onChange={(e) => set({ question: e.target.value })} />
            </label>
            <label className="field">
              <span>Answer the bot gives</span>
              <textarea value={f.answer} onChange={(e) => set({ answer: e.target.value })} rows={5} />
            </label>
            <label className="field">
              <span>Other words people use, comma separated (helps matching)</span>
              <input value={f.keywords.join(', ')} onChange={(e) => set({ keywords: e.target.value.split(',').map((k) => k.trim()).filter(Boolean) })} />
            </label>
            <div className="actions">
              <button
                className="btn primary"
                disabled={!dirty}
                onClick={async () => {
                  setMsg(null);
                  try {
                    const saved = await backend.saveKb({ ...kb, faqs });
                    setFaqs(saved.faqs);
                    onSaved(saved);
                    setMsg({ ok: true, text: 'Saved. The bot uses the new answers straight away.' });
                  } catch (e) {
                    setMsg({ ok: false, text: errText(e) });
                  }
                }}
              >
                Save changes
              </button>
              <button className="btn danger" onClick={() => (setFaqs(faqs.filter((_, i) => i !== sel)), setSel(Math.max(0, sel - 1)))}>
                <Icon name="trash" size={14} /> Delete
              </button>
              {dirty && <span className="small muted">Unsaved changes</span>}
              {msg && <span className={`small`} style={{ color: msg.ok ? 'var(--good)' : 'var(--bad)' }}>{msg.text}</span>}
            </div>
          </section>
        )}
        <section className="card panel stack">
          <h2 style={{ margin: 0 }}>Try a question</h2>
          <input className="input" placeholder="e.g. can I send my order back?" value={test} onChange={(e) => setTest(e.target.value)} />
          {tried && (
            <>
              <div className="row bot">
                <span className="mini">
                  <Leaf size={14} />
                </span>
                <div className="bubble">{tried.text}</div>
              </div>
              <div className="small muted">
                {matches.length
                  ? matches.map((m) => (
                      <div key={m.faq.id}>
                        {m.faq.question} <span className="score">score {m.score.toFixed(1)}</span>
                      </div>
                    ))
                  : 'No FAQ matched. The bot will say it doesn’t know and offer a person.'}
              </div>
            </>
          )}
          <p className="small muted" style={{ margin: 0 }}>
            Tests the built-in engine with your unsaved edits. With Claude connected, Claude reads these same answers.
          </p>
        </section>
      </div>
    </div>
  );
}

function Install({ config }: { config: Config }) {
  const origin = location.origin + location.pathname.replace(/index\.html$/, '');
  const snippet = `<script src="${origin}embed.js" async></script>`;
  const [copied, setCopied] = useState(false);
  return (
    <div className="two">
      <section className="card panel stack">
        <h2 style={{ margin: 0 }}>Add the chat to any website</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Paste this before <code>&lt;/body&gt;</code> on every page. Works with Shopify, WordPress, Wix, Squarespace or plain HTML.
        </p>
        <pre className="code">{snippet}</pre>
        <div>
          <button
            className="btn"
            onClick={() => {
              void navigator.clipboard?.writeText(snippet).then(() => setCopied(true));
            }}
          >
            <Icon name="copy" size={14} /> {copied ? 'Copied' : 'Copy code'}
          </button>
        </div>
        <h2 style={{ margin: '8px 0 0' }}>Answers</h2>
        {config.mode === 'claude' ? (
          <div className="banner info small">Connected to Claude. Replies are written by Claude from your knowledge base, with order lookups and hand-off to your team.</div>
        ) : (
          <ol className="steps">
            <li>Run the included Node server (see README).</li>
            <li>
              Set <code>ANTHROPIC_API_KEY</code> to connect Claude. Without it, the built-in engine answers from your FAQs.
            </li>
            <li>Edit answers in the Knowledge base tab; both engines use them.</li>
          </ol>
        )}
      </section>
      <div className="stack">
        <section className="card panel stack">
          <h2 style={{ margin: 0 }}>
            LINE <span className={`tag ${config.channels.line ? 'accent' : ''}`}>{config.channels.line ? 'Connected' : 'Not connected'}</span>
          </h2>
          <ol className="steps">
            <li>Create a Messaging API channel in the LINE Developers console.</li>
            <li>
              Set <code>LINE_CHANNEL_SECRET</code> and <code>LINE_ACCESS_TOKEN</code> on the server.
            </li>
            <li>
              Webhook URL: <code>{origin}webhooks/line</code>, and turn on “Use webhook”.
            </li>
          </ol>
        </section>
        <section className="card panel stack">
          <h2 style={{ margin: 0 }}>
            Discord <span className={`tag ${config.channels.discord ? 'accent' : ''}`}>{config.channels.discord ? 'Connected' : 'Not connected'}</span>
          </h2>
          <ol className="steps">
            <li>Create an application in the Discord Developer Portal and add it to your server.</li>
            <li>
              Set <code>DISCORD_PUBLIC_KEY</code>, then run <code>npm run discord:register</code> once to add the <code>/ask</code> command.
            </li>
            <li>
              Interactions endpoint URL: <code>{origin}webhooks/discord</code>
            </li>
          </ol>
        </section>
        {backend.reset && (
          <section className="card panel stack">
            <h2 style={{ margin: 0 }}>Demo data</h2>
            <p className="small muted" style={{ margin: 0 }}>
              Restore the sample answers and conversations. Only affects this browser.
            </p>
            <div>
              <button className="btn danger" onClick={async () => (await backend.reset!(), location.reload())}>
                Reset demo
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
