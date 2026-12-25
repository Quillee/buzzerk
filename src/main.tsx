import '@fontsource/bebas-neue/400.css';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/700.css';
import './styles/index.css';
import { createBrowserHistory, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRecovery } from './app/browserRecovery';
import { createAppRouter } from './app/createAppRouter';
import { createBrowserSound } from './app/sound';
import { readPeerConfig } from './transport/peerConfig';
import { createPeerTransport } from './transport/peerTransport';

const transport = createPeerTransport(readPeerConfig(import.meta.env));

const router = createAppRouter({
  context: { transport, recovery: createBrowserRecovery(), sound: createBrowserSound() },
  history: createBrowserHistory(),
  basepath: import.meta.env.BASE_URL,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
