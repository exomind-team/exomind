import React from 'react';
import ReactDOM from 'react-dom/client';
import { SyncDemo } from './beta/sync-demo/SyncDemo';
import './beta/sync-demo/sync-demo.css';

/** Standalone entry for the sync interaction demo.
 *
 * Deliberately separate from beta-main.tsx: the demo must never pull the real
 * Host, real profiles, or the native IPC path into its bundle. Everything it
 * touches lives in sync-demo/federation.ts, which is in-memory only. */
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <SyncDemo />
  </React.StrictMode>,
);
