import React, { useState } from "react";
import { Badge } from "../ui/badge";
import { AlertTriangle, Copy, CheckCircle2 } from "lucide-react";

/**
 * Displays rich developer error diagnostics (summary, error class/code, route, requestId, and stack trace)
 * whenever a logged or live request encountered an error.
 */
export function ErrorDetailsCallout({ row }) {
  const [copiedStack, setCopiedStack] = useState(false);

  if (!row) return null;

  const summary = row.errors || row.errorMessage || row.errorDetails?.message;
  const details = row.errorDetails || null;

  if (!summary && !details) return null;

  const handleCopyStack = () => {
    const text = [
      summary,
      details?.route ? `Route: ${details.route}` : null,
      details?.requestId ? `Request ID: ${details.requestId}` : null,
      details?.stack || null,
    ]
      .filter(Boolean)
      .join("\n");
    navigator.clipboard.writeText(text);
    setCopiedStack(true);
    setTimeout(() => setCopiedStack(false), 1800);
  };

  return (
    <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-destructive space-y-2 min-w-0 max-w-full overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap text-xs font-semibold">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{details?.name || "Error"}</span>
          {details?.code && (
            <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-destructive/40 text-destructive font-mono">
              {details.code}
            </Badge>
          )}
          {details?.source && (
            <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-destructive/30 text-destructive/80 font-mono">
              {details.source}
            </Badge>
          )}
          {details?.route && (
            <span className="text-[10px] font-mono text-destructive/80">
              route: {details.route}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={handleCopyStack}
          className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded border border-destructive/30 hover:bg-destructive/15 transition-colors"
        >
          {copiedStack ? <CheckCircle2 className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          <span>{copiedStack ? "Copied" : "Copy Error"}</span>
        </button>
      </div>

      {summary && (
        <div className="text-xs font-mono break-words leading-relaxed">{summary}</div>
      )}

      {details?.cause && (
        <div className="text-[11px] font-mono text-destructive/90">
          <strong>Cause:</strong> {details.cause}
        </div>
      )}

      {details?.stack && (
        <pre className="mt-1 p-2.5 rounded bg-black/40 border border-destructive/20 text-[11px] leading-relaxed font-mono text-red-200 overflow-x-auto max-h-60 whitespace-pre">
          {details.stack}
        </pre>
      )}
    </div>
  );
}
