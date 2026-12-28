import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) window.dispatchEvent(new Event('sw-updated')); });
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
