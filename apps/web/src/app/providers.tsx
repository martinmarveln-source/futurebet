'use client';

import { QueryClient, QueryClientProvider, QueryCache, MutationCache } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Toaster, toast } from 'sonner';
import { useEffect, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import FriendlyErrorView from '@/components/FriendlyErrorView';
import {
  attemptChunkAutoReload,
  isChunkError,
  isServiceOutageError,
  reportClientIssue,
} from '@/utils/clientErrorReporter';

// Create a client that persists across re-renders
function makeQueryClient() {
  const handleError = (error: Error | any) => {
    if (error?.name === 'AbortError') return;
    const msg = error?.response?.data?.error || error?.message || 'An unexpected error occurred';

    // Don't toast for common 401s or premium gate rejections handled by the UI
    const lowerMsg = String(msg).toLowerCase();
    if (
      lowerMsg.includes('unauthorized') ||
      lowerMsg.includes('not logged in') ||
      lowerMsg.includes('premium_required') ||
      lowerMsg.includes('compare_access_denied')
    ) {
      return;
    }

    reportClientIssue({
      title: isServiceOutageError(msg) ? 'API Data Outage' : 'Frontend Query Error',
      message: String(msg),
    });

    if (isServiceOutageError(msg)) {
      toast.info('Live data feed is temporarily refreshing.', {
        id: 'futurebet-connection-notice',
        description: 'Our team has been notified automatically. Please try again shortly.',
        duration: 5000,
      });
      return;
    }

    toast.warning('Temporary connection hiccup.', {
      id: `fb-warn-${lowerMsg.slice(0, 32)}`,
      description: 'Please retry in a moment. Our team has been notified if this persists.',
    });
  };

  return new QueryClient({
    queryCache: new QueryCache({
      onError: handleError,
    }),
    mutationCache: new MutationCache({
      onError: handleError,
    }),
    defaultOptions: {
      queries: {
        // Cache data cleanly and avoid redundant refetch bursts on tab focus
        staleTime: 2 * 60 * 1000,
        gcTime: 10 * 60 * 1000,
        refetchOnWindowFocus: false,
        retry: 1,
      },
    },
  });
}

let browserQueryClient: QueryClient | undefined = undefined;

function getQueryClient() {
  if (typeof window === 'undefined') {
    // Server: always make a new query client
    return makeQueryClient();
  } else {
    // Browser: make a new query client if we don't already have one
    if (!browserQueryClient) browserQueryClient = makeQueryClient();
    return browserQueryClient;
  }
}

function ErrorFallback({ error, resetErrorBoundary }: any) {
  return <FriendlyErrorView error={error} onRetry={resetErrorBoundary} />;
}

export function Providers({ children }: { children: ReactNode }) {
  // Initialize query client once
  const [queryClient] = useState(() => getQueryClient());

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onError = (event: ErrorEvent) => {
      const err = event?.error || event?.message;
      if (!err) return;
      const msg = String(err?.message || err);
      if (msg.includes('ResizeObserver loop')) return;
      if (isChunkError(err)) {
        attemptChunkAutoReload(err);
      }
      reportClientIssue({
        title: isChunkError(err) ? 'Window Chunk Error' : 'Uncaught Browser Error',
        message: msg,
        details: `${event?.filename || ''}:${event?.lineno || ''}`,
      });
    };

    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event?.reason;
      const msg = String(reason?.message || reason || '');
      if (!msg || reason?.name === 'AbortError') return;
      if (isChunkError(reason)) {
        attemptChunkAutoReload(reason);
      }
      reportClientIssue({
        title: 'Unhandled Async Error',
        message: msg,
      });
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary FallbackComponent={ErrorFallback}>
        {children}
      </ErrorBoundary>
      <Toaster 
        position="bottom-right" 
        richColors 
        theme="system" 
        closeButton 
        toastOptions={{
          style: {
            borderRadius: '16px',
          },
        }}
      />
    </QueryClientProvider>
  );
}
