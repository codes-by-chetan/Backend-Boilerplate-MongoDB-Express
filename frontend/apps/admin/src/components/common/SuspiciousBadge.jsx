import React from "react";
import { ShieldAlert, Ban } from "lucide-react";
import { classifySuspiciousRecord } from "../../lib/utils";

/**
 * Compact security badge highlighted on suspicious request rows across DB logs,
 * Live Stream, Archive Explorer, and IP History tables.
 */
export function SuspiciousBadge({ record, compact = false }) {
  const threat = classifySuspiciousRecord(record);
  if (!threat.isSuspicious) return null;

  return (
    <span
      className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 dark:text-rose-400 whitespace-nowrap shrink-0"
      title={`${threat.label}: ${threat.description}`}
    >
      <ShieldAlert className="h-3 w-3 shrink-0" />
      <span>{compact ? threat.shortLabel : threat.label}</span>
      {threat.rateLimited && (
        <span className="ml-0.5 rounded bg-rose-600/20 px-1 text-[9px] font-mono uppercase">
          429
        </span>
      )}
    </span>
  );
}

/**
 * Detailed security review callout shown in request/archive/stream inspect modals.
 */
export function SuspiciousCallout({ record }) {
  const threat = classifySuspiciousRecord(record);
  if (!threat.isSuspicious) return null;

  const targetUrl = record?.requestUrl || record?.path || record?.url || "/";
  const isEnvTrap = threat.reason === "env_honeypot_probe";

  return (
    <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300 space-y-2 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap text-xs font-semibold">
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-500" />
          <span>Suspicious Activity Flagged: {threat.label}</span>
          <span className="rounded border border-rose-500/35 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px]">
            {threat.reason}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {threat.strikeCount !== null && (
            <span className="rounded border border-rose-500/30 bg-background/60 px-2 py-0.5 font-mono text-[10px] font-semibold">
              Strike #{threat.strikeCount}
            </span>
          )}
          {threat.rateLimited && (
            <span className="inline-flex items-center gap-1 rounded border border-rose-500/50 bg-rose-600/20 px-2 py-0.5 font-mono text-[10px] font-bold">
              <Ban className="h-3 w-3" />
              Rate-Limited (429)
            </span>
          )}
        </div>
      </div>

      <p className="text-xs leading-relaxed">
        {threat.description}
      </p>

      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
        <span className="rounded border border-rose-500/25 bg-black/20 px-2 py-0.5 break-all">
          Target: {targetUrl}
        </span>
        {isEnvTrap && (
          <span className="rounded border border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5">
            Decoy plain-text counter-message served
          </span>
        )}
      </div>
    </div>
  );
}
