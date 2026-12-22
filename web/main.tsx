import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
// A new QR code scanned while the app is already open in this tab.
window.addEventListener('hashchange', () => location.reload());
