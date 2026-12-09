import React from 'react';
import ReactDOM from 'react-dom/client';
import { SyncDemo } from './beta/sync-demo/SyncDemo';
import './index.css';
import './beta/beta-ui.css';
import './beta/beta-now.css';
import './beta/sync-demo/sync-demo.css';
import './beta/sync-demo/sync-demo-design.css';

/** Design-reference entry for the sync interaction demo.
 *
 * `sync-demo.html` renders the shipping product with a mocked client. This
 * page is the other half: the design the user approved, kept side by side so
 * the product can be compared against it rather than drifting from it. It is
 * a comparison artifact, never a product surface. */
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <SyncDemo />
  </React.StrictMode>,
);
