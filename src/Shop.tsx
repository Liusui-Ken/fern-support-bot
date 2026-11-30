import { useEffect, useState } from 'react';
import { backend, type Config } from './backend.ts';
import { ChatWidget } from './components/ChatWidget.tsx';
import { Icon, Leaf } from './components/Icons.tsx';
import { DEFAULT_KB } from './lib/kb.ts';
import { useTheme } from './util.ts';

// Soft colour blocks stand in for product photos.
const SWATCH: Record<string, [string, string]> = {
  Tableware: ['#d9cbb7', '#a48a6a'],
  Linen: ['#c9d3c3', '#7f9478'],
  Candles: ['#ead9b8', '#c49a4c'],
  Kitchen: ['#d7c2a8', '#8a6a48'],
  Decor: ['#cdd4d8', '#7d8d96'],
  Gifts: ['#e2cdc8', '#b07a6e'],
};

function Swatch({ category, label }: { category: string; label?: string }) {
  const [a, b] = SWATCH[category] ?? ['#ddd', '#999'];
  return (
    <div className="ph" style={{ background: `radial-gradient(circle at 35% 30%, ${a}, ${b})` }} role="img" aria-label={label ?? category}>
      <Leaf size={28} color="rgba(255,255,255,0.55)" />
    </div>
  );
}

export function Shop() {
  const [config, setConfig] = useState<Config | null>(null);
  const { dark, toggle } = useTheme();
  useEffect(() => {
    backend.config().then(setConfig, () => setConfig(null));
  }, []);
  const products = DEFAULT_KB.products.filter((p) => p.category !== 'Gifts').slice(0, 8);

  return (
    <>
      <header className="nav">
        <a className="logo" href="#/">
          <Leaf size={22} color="var(--accent)" /> Fernwood Home
        </a>
        <nav className="nav-links" aria-label="Shop">
          <a href="#shop">Shop</a>
          <a href="#shop">Tableware</a>
          <a href="#shop">Linen</a>
          <a href="#/admin">Staff dashboard</a>
        </nav>
        <button className="icon-btn" onClick={toggle} aria-label={dark ? 'Light mode' : 'Dark mode'}>
          <Icon name={dark ? 'sun' : 'moon'} />
        </button>
      </header>
      <main>
        <section className="wrap shop-hero">
          <div>
            <p className="muted small" style={{ textTransform: 'uppercase', letterSpacing: '0.14em' }}>
              Handmade in Portland
            </p>
            <h1>Slow-made homeware for everyday tables.</h1>
            <p>Hand-thrown stoneware, stonewashed linen and beeswax candles. Free US shipping over $75, 30-day returns.</p>
            <p className="small">
              Try the assistant in the corner: ask about an order (try <b>FW-10421</b> with <b>sam@example.com</b>), returns, shipping or a product.
            </p>
          </div>
          <div className="hero-tiles" aria-hidden="true">
            {['Tableware', 'Linen', 'Candles', 'Decor'].map((c) => (
              <div key={c} className="tile" style={{ background: `radial-gradient(circle at 35% 30%, ${SWATCH[c][0]}, ${SWATCH[c][1]})` }}>
                <Leaf size={36} color="rgba(255,255,255,0.5)" />
              </div>
            ))}
          </div>
        </section>

        <section className="wrap" id="shop">
          <h2 className="section-title">Bestsellers</h2>
          <div className="products">
            {products.map((p) => (
              <article className="product" key={p.id}>
                <Swatch category={p.category} label={p.name} />
                <h3>{p.name}</h3>
                <div className="small muted">{p.description}</div>
                <div style={{ marginTop: 4 }}>
                  <span className="price">${p.price}</span> {p.stock === 0 ? <span className="tag bad">Sold out</span> : p.stock < 10 ? <span className="tag">Only {p.stock} left</span> : null}
                </div>
              </article>
            ))}
          </div>

          <h2 className="section-title">Why Fernwood</h2>
          <div className="perks">
            <div className="card">
              <b>Free shipping over $75</b>
              <p className="small muted" style={{ marginBottom: 0 }}>
                Ships in 1–2 business days, delivered in 3–5.
              </p>
            </div>
            <div className="card">
              <b>30-day returns</b>
              <p className="small muted" style={{ marginBottom: 0 }}>
                Changed your mind? Send it back, free in the US.
              </p>
            </div>
            <div className="card">
              <b>Help when you need it</b>
              <p className="small muted" style={{ marginBottom: 0 }}>
                Fern answers instantly, day and night; our team replies by email on weekdays.
              </p>
            </div>
          </div>
        </section>
      </main>
      <footer className="foot">
        Fernwood Home is a fictional shop built as a portfolio demo of an AI support assistant. · <a href="#/admin">Staff dashboard</a>
      </footer>
      {config && <ChatWidget config={config} />}
    </>
  );
}
