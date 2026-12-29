import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { registerPWA } from './pwa';
import { extractJoinTokenFromPath } from './services/canteenQr';

const JoinCanteen = React.lazy(() => import('./components/auth/JoinCanteen'));

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const joinToken = extractJoinTokenFromPath(window.location.pathname);

const root = ReactDOM.createRoot(rootElement);
if (joinToken) {
  root.render(
    <React.StrictMode>
      <React.Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-white text-sm text-gray-600">
            Loading…
          </div>
        }
      >
        <JoinCanteen token={joinToken} />
      </React.Suspense>
    </React.StrictMode>
  );
} else {
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
  registerPWA();
}
