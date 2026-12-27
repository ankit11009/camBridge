import { useAuthStore } from './store/authStore';
import { useNotificationStore } from './store/notificationStore';
import { refreshSession } from './api/client';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import './styles/globals.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

// Refresh native media cookies and reconnect Socket.IO before the JWT expires,
// even when surveillance is the only open view and no API requests are made.
let refreshTimer: ReturnType<typeof setTimeout>;
function scheduleRefresh(token: string | null) {
  clearTimeout(refreshTimer);
  if (!token) return;
  try {
    const { exp } = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (!Number.isFinite(exp)) throw new Error();
    const remaining = exp * 1000 - Date.now();
    const retry = () => refreshSession().catch(() => {
      if (useAuthStore.getState().accessToken === token) refreshTimer = setTimeout(retry, 10000);
    });
    refreshTimer = setTimeout(retry, Math.max(0, remaining - Math.min(60000, remaining / 4)));
  } catch { useAuthStore.getState().logout(); }
}
useAuthStore.subscribe((state, previous) => {
  if (previous.user?.id !== state.user?.id) {
    queryClient.clear();
    useNotificationStore.getState().clearAll();
  }
  scheduleRefresh(state.accessToken);
});
scheduleRefresh(useAuthStore.getState().accessToken);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>,
);
