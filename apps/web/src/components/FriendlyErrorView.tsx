"use client";

import React, { useEffect, useState } from "react";
import { RefreshCw, Home, ShieldCheck, Wifi } from "lucide-react";
import {
  attemptChunkAutoReload,
  getFriendlyErrorCopy,
  reportClientIssue,
} from "@/utils/clientErrorReporter";

export default function FriendlyErrorView({
  error,
  onRetry,
  fullScreen = false,
}: {
  error?: Error | any;
  onRetry?: () => void;
  fullScreen?: boolean;
}) {
  const [reloadingChunk, setReloadingChunk] = useState(false);
  const copy = getFriendlyErrorCopy(error);

  useEffect(() => {
    const msg = String(error?.message || error || "Unexpected UI exception");
    reportClientIssue({
      title: copy.isChunk
        ? "Client Chunk Update Mismatch"
        : copy.isOutage
        ? "Client Service Disruption"
        : "Client Runtime Exception",
      message: msg,
      details: String(error?.stack || "").slice(0, 500),
    });

    if (copy.isChunk) {
      const triggered = attemptChunkAutoReload(error);
      if (triggered) setReloadingChunk(true);
    }
  }, [error, copy.isChunk, copy.isOutage]);

  const handleRetry = () => {
    if (copy.isChunk && typeof window !== "undefined") {
      window.location.reload();
      return;
    }
    if (typeof onRetry === "function") {
      onRetry();
    } else if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  return (
    <div
      className={
        fullScreen
          ? "min-h-screen bg-slate-50 dark:bg-[#030712] flex flex-col items-center justify-center p-6 text-center"
          : "flex flex-col items-center justify-center min-h-[60vh] p-6 text-center"
      }
    >
      <div className="relative max-w-md w-full rounded-3xl p-[1px] bg-gradient-to-b from-blue-500/25 via-slate-300/30 to-emerald-500/20 dark:from-blue-500/20 dark:via-white/10 dark:to-emerald-500/15 shadow-2xl">
        <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl rounded-[23px] p-8 flex flex-col items-center">
          <div className="w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-5 border border-blue-200/70 dark:border-blue-500/25 shadow-sm">
            {copy.isOutage ? (
              <Wifi size={26} strokeWidth={2.2} />
            ) : (
              <ShieldCheck size={26} strokeWidth={2.2} />
            )}
          </div>

          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-widest bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-slate-300 mb-3">
            FutureBet System Care
          </span>

          <h2 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight mb-2.5">
            {copy.title}
          </h2>

          <p className="text-sm text-slate-600 dark:text-slate-300 mb-6 leading-relaxed">
            {reloadingChunk
              ? "Loading the latest FutureBet update now..."
              : copy.description}
          </p>

          <div className="w-full rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/10 px-4 py-3 mb-6 text-xs text-slate-500 dark:text-slate-400">
            Automatic telemetry has alerted our Telegram operations channel.
          </div>

          <div className="flex flex-col sm:flex-row gap-3 w-full">
            <button
              type="button"
              onClick={() => {
                if (typeof window !== "undefined") window.location.href = "/";
              }}
              className="flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-bold bg-slate-100 dark:bg-white/10 text-slate-800 dark:text-white hover:bg-slate-200 dark:hover:bg-white/15 transition-colors"
            >
              <Home size={16} />
              Go Home
            </button>
            <button
              type="button"
              onClick={handleRetry}
              className="flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-bold bg-blue-600 text-white hover:bg-blue-700 shadow-lg shadow-blue-500/25 transition-all"
            >
              <RefreshCw size={16} className={reloadingChunk ? "animate-spin" : ""} />
              {reloadingChunk ? "Reloading..." : "Refresh Page"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Hook-safe telemetry component that notifies `/api/report-error` once per dedup window
 * without adding conditional hook calls to parent components.
 */
export function SilentErrorReporter({
  title,
  error,
  statusCode,
}: {
  title: string;
  error?: unknown;
  statusCode?: number;
}) {
  const errMessage = String((error as any)?.message || error || title || "");
  const errStack = String((error as any)?.stack || "").slice(0, 400);

  useEffect(() => {
    if (!error) return;
    reportClientIssue({
      title,
      message: errMessage,
      statusCode,
      details: errStack,
    });
  }, [title, errMessage, errStack, statusCode, error]);

  return null;
}

/**
 * Calm, brand-aligned inline fallback card for temporary data-feed or DB reconnections.
 */
export function ReconnectNoticeCard({
  title = "Live Feed Reconnecting",
  description = "Our data server is temporarily reconnecting. Our team has been automatically notified — please retry shortly.",
  error,
  reportTitle,
  darkMode,
  onRetry,
  retryLabel = "Retry Connection",
  className = "",
}: {
  title?: string;
  description?: string;
  error?: unknown;
  reportTitle?: string;
  darkMode?: boolean;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}) {
  const [retrying, setRetrying] = useState(false);

  const shellClass =
    darkMode === true
      ? "bg-slate-900/80 border-slate-700/80 text-slate-100"
      : darkMode === false
      ? "bg-white border-slate-200 text-slate-900 shadow-sm"
      : "bg-white dark:bg-slate-900/85 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 shadow-sm";

  const iconBoxClass =
    darkMode === true
      ? "bg-blue-500/15 border-blue-500/25 text-blue-400"
      : darkMode === false
      ? "bg-blue-50 border-blue-200 text-blue-600"
      : "bg-blue-50 dark:bg-blue-500/15 border-blue-200 dark:border-blue-500/25 text-blue-600 dark:text-blue-400";

  const subTextClass =
    darkMode === true
      ? "text-slate-300"
      : darkMode === false
      ? "text-slate-600"
      : "text-slate-600 dark:text-slate-300";

  const handleRetryClick = async () => {
    setRetrying(true);
    try {
      if (typeof onRetry === "function") {
        await Promise.resolve(onRetry());
      } else if (typeof window !== "undefined") {
        window.location.reload();
      }
    } finally {
      setTimeout(() => setRetrying(false), 600);
    }
  };

  return (
    <div className={`rounded-2xl border p-6 sm:p-7 text-center ${shellClass} ${className}`}>
      {error ? (
        <SilentErrorReporter title={reportTitle || title} error={error} />
      ) : null}
      <div className="max-w-md mx-auto flex flex-col items-center">
        <div
          className={`w-12 h-12 rounded-2xl border flex items-center justify-center mb-3.5 ${iconBoxClass}`}
        >
          <Wifi size={22} strokeWidth={2.2} />
        </div>
        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-widest bg-blue-500/10 text-blue-600 dark:text-blue-400 mb-2">
          System Care
        </span>
        <h3 className="text-base sm:text-lg font-black tracking-tight mb-1.5">
          {title}
        </h3>
        <p className={`text-xs sm:text-sm leading-relaxed mb-4 ${subTextClass}`}>
          {description}
        </p>
        <button
          type="button"
          onClick={handleRetryClick}
          disabled={retrying}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white shadow-md shadow-blue-500/20 transition-all"
        >
          <RefreshCw size={15} className={retrying ? "animate-spin" : ""} />
          {retrying ? "Reconnecting..." : retryLabel}
        </button>
      </div>
    </div>
  );
}
