import React from 'react';
import ReactDOM from 'react-dom/client';
import { SyncProductDemo } from './beta/sync-demo/SyncProductDemo';
import './index.css';
import './beta/beta-ui.css';
import './beta/beta-now.css';
import './beta/sync-demo/sync-demo.css';

/** Standalone entry for the two-panel sync demo.
 *
 * The panels render the shipping `BetaApp`; only `BetaPeersClient` is a mock
 * (see `sync-demo/mock-peers-client.ts`). Nothing here reaches IPC, a real
 * profile, or a socket. */
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <SyncProductDemo />
  </React.StrictMode>,
);
