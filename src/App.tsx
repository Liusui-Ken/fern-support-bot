import { useEffect, useState } from 'react';
import { Admin } from './admin/Admin.tsx';
import { backend, type Config } from './backend.ts';
import { ChatWidget } from './components/ChatWidget.tsx';
import { Shop } from './Shop.tsx';
import { useRoute } from './util.ts';

/** #/widget is what embed.js loads in an iframe on a customer's own website. */
function EmbeddedWidget() {
  const [config, setConfig] = useState<Config | null>(null);
  useEffect(() => {
    document.body.classList.add('embedded');
    backend.config().then(setConfig, () => setConfig(null));
  }, []);
  return config ? <ChatWidget config={config} embedded /> : null;
}

export default function App() {
  const { path } = useRoute();
  if (path === '/widget') return <EmbeddedWidget />;
  if (path === '/admin') return <Admin />;
  return <Shop />;
}
