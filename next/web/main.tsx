import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './styles.css';
import './studio.css';
import './workspace.css';
import './market-pages.css';
import './portfolio.css';
import './portfolio-views.css';
import './notifications.css';

// Every section starts at its own heading, including after reading a long answer.
window.history.scrollRestoration = 'manual';
createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const registerShell = () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}finance-shell.js`, { updateViaCache: 'none' }).catch(() => {});
  };
  if (document.readyState === 'complete') registerShell();
  else window.addEventListener('load', registerShell, { once: true });
}
