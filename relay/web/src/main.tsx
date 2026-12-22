import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import App from './App';
import './styles.css';

const el = document.getElementById('root');
if (!el) throw new Error('#root element missing from index.html');

// Drawn before this file has finished running, not a moment later: the built page asks for this
// file with blocking="render" (vite.config.ts), so the browser's first paint already has the app
// in it (the frame for the person this browser remembers: App.tsx), never the empty page before it.
const root = createRoot(el);
flushSync(() => {
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
