import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { backend, type Config } from '../backend.ts';
import { errText } from '../util.ts';
import { Icon, Leaf } from './Icons.tsx';

interface Msg {
  role: 'user' | 'bot';
  text: string;
  suggestions?: string[];
  handoff?: boolean;
}

const SAVE = 'fern-chat';
const STARTERS = ['Where is my order?', 'Return policy', 'Shipping costs', 'Do you have candles?'];

/** Links and email addresses in replies become clickable; everything else stays plain text. */
function linkify(text: string): ReactNode[] {
  return text.split(/(\bhttps?:\/\/\S+|[\w.+-]+@[\w-]+\.[\w.]+|\b[\w-]+\.example\/[\w/-]+)/g).map((part, i) => {
    if (/@/.test(part) && !/\s/.test(part)) return <a key={i} href={`mailto:${part}`}>{part}</a>;
    if (/^https?:\/\//.test(part)) return <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a>;
    if (/\.example\//.test(part)) return <a key={i} href={`https://${part}`} target="_blank" rel="noreferrer">{part}</a>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function load(): { id: string | null; msgs: Msg[]; rated: boolean } {
  try {
    const s = JSON.parse(sessionStorage.getItem(SAVE) ?? 'null');
    if (s && Array.isArray(s.msgs)) return s;
  } catch {
    /* fresh start */
  }
  return { id: null, msgs: [], rated: false };
}

export function ChatWidget({ config, embedded = false, startOpen = false }: { config: Config; embedded?: boolean; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [teaser, setTeaser] = useState(false);
  const [saved] = useState(load);
  const [id, setId] = useState<string | null>(saved.id);
  const [msgs, setMsgs] = useState<Msg[]>(saved.msgs);
  const [rated, setRated] = useState(saved.rated);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [menu, setMenu] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const store = config.store;

  useEffect(() => {
    try {
      sessionStorage.setItem(SAVE, JSON.stringify({ id, msgs, rated }));
    } catch {
      /* not remembered across reloads */
    }
  }, [id, msgs, rated]);

  // A friendly nudge a few seconds after arriving, like real shop widgets.
  useEffect(() => {
    if (open || msgs.length || embedded) return;
    const t = setTimeout(() => setTeaser(true), 2500);
    return () => clearTimeout(t);
  }, [open, msgs.length, embedded]);

  // Inside an iframe on someone else's site: tell the host page how big to make the frame.
  useEffect(() => {
    if (embedded) parent.postMessage({ type: 'fern:size', open }, '*');
  }, [open, embedded]);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [msgs, waiting, open]);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  const send = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    setDraft('');
    setMenu(false);
    setBusy(true);
    setWaiting(true);
    setMsgs((m) => [...m.map((x) => ({ ...x, suggestions: undefined })), { role: 'user', text: t }]);
    let started = false;
    try {
      const r = await backend.chat(id, t, (delta) => {
        if (!started) {
          started = true;
          setWaiting(false);
          setMsgs((m) => [...m, { role: 'bot', text: delta }]);
        } else setMsgs((m) => [...m.slice(0, -1), { ...m[m.length - 1], text: m[m.length - 1].text + delta }]);
      });
      setId(r.conversationId);
      setMsgs((m) => {
        const last = m[m.length - 1];
        const final = { role: 'bot' as const, text: r.reply.text, suggestions: r.reply.suggestions, handoff: r.reply.handoff };
        return last?.role === 'bot' && started ? [...m.slice(0, -1), final] : [...m, final];
      });
    } catch (e) {
      setMsgs((m) => [...m, { role: 'bot', text: `Sorry, I couldn’t reply just now (${errText(e)}). You can also email ${store.email}.` }]);
    } finally {
      setBusy(false);
      setWaiting(false);
      input.current?.focus();
    }
  };

  const restart = () => {
    setMsgs([]);
    setId(null);
    setRated(false);
    setMenu(false);
  };

  const botReplies = msgs.filter((m) => m.role === 'bot').length;

  if (!open) {
    return (
      <>
        {teaser && (
          <div className="teaser" role="button" tabIndex={0} onClick={() => (setOpen(true), setTeaser(false))} onKeyDown={(e) => e.key === 'Enter' && setOpen(true)}>
            Hi! 👋 Questions about an order or a product? I can help.
          </div>
        )}
        <button className="launcher" onClick={() => (setOpen(true), setTeaser(false))} aria-label={`Chat with ${store.botName}`}>
          <Icon name="chat" size={26} />
          {teaser && <span className="dot" aria-hidden="true" />}
        </button>
      </>
    );
  }

  return (
    <section className="chat" role="dialog" aria-label={`Chat with ${store.botName}`}>
      <header className="chat-head">
        <span className="avatar">
          <Leaf size={20} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>{store.botName}</b>
          <span>Online · replies instantly</span>
        </div>
        <button className="icon-btn" aria-label="Options" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <Icon name="more" />
        </button>
        <button className="icon-btn" aria-label="Close chat" onClick={() => setOpen(false)}>
          <Icon name="close" />
        </button>
      </header>
      {menu && (
        <div className="menu" role="menu">
          <button role="menuitem" onClick={() => void send('I’d like to talk to a person')}>
            Talk to a person
          </button>
          <button role="menuitem" onClick={restart}>
            Start a new conversation
          </button>
        </div>
      )}
      {config.mode === 'demo' && (
        <div className="demo-note">
          <b>Demo mode</b> · answers from the store’s FAQ, no AI service connected
        </div>
      )}
      <div className="msgs" ref={list} aria-live="polite">
        <div className="row bot">
          <span className="mini">
            <Leaf size={14} />
          </span>
          <div className="bubble">{store.greeting}</div>
        </div>
        {!msgs.length && (
          <div className="sugg">
            {STARTERS.map((s) => (
              <button key={s} onClick={() => void send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {msgs.map((m, i) => (
          <Fragment key={i}>
            <div className={`row ${m.role}`}>
              {m.role === 'bot' && (
                <span className="mini">
                  <Leaf size={14} />
                </span>
              )}
              <div className="bubble">{linkify(m.text)}</div>
            </div>
            {m.handoff && <div className="handoff-note">Conversation passed to the {store.name} team</div>}
            {i === msgs.length - 1 && !busy && m.suggestions && m.suggestions.length > 0 && (
              <div className="sugg">
                {m.suggestions.map((s) => (
                  <button key={s} onClick={() => void send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
          </Fragment>
        ))}
        {waiting && (
          <div className="row bot">
            <span className="mini">
              <Leaf size={14} />
            </span>
            <div className="bubble" aria-label={`${store.botName} is typing`}>
              <span className="typing">
                <i />
                <i />
                <i />
              </span>
            </div>
          </div>
        )}
        {id && botReplies >= 2 && !busy && (
          <div className="rate">
            {rated ? (
              'Thanks for the feedback!'
            ) : (
              <>
                Was this helpful?
                <button aria-label="Yes, helpful" onClick={() => (setRated(true), void backend.rate(id, 'up'))}>
                  <Icon name="thumbUp" size={14} />
                </button>
                <button aria-label="Not helpful" onClick={() => (setRated(true), void backend.rate(id, 'down'))}>
                  <Icon name="thumbDown" size={14} />
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <form
        className="compose"
        onSubmit={(e) => {
          e.preventDefault();
          void send(draft);
        }}
      >
        <textarea
          ref={input}
          rows={1}
          value={draft}
          maxLength={1000}
          placeholder="Type your question…"
          aria-label="Message"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(draft);
            }
          }}
        />
        <button className="send" disabled={!draft.trim() || busy} aria-label="Send">
          <Icon name="send" size={18} />
        </button>
      </form>
      <div className="powered">{config.mode === 'claude' ? 'AI assistant · can make mistakes' : 'Automated assistant'}</div>
    </section>
  );
}
