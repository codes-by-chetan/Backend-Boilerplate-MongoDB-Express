import React, { useState } from "react";
import {
  Monitor,
  Smartphone,
  Tablet,
  Bot,
  Terminal,
  HelpCircle,
  Copy,
  CheckCircle2,
} from "lucide-react";
import { extractRequestBrowser } from "../../lib/utils";

const getClientHighlightStyle = (info) => {
  if (!info || info.browser === "Unknown") {
    return {
      typeLabel: "Unknown",
      Icon: HelpCircle,
      badgeClass: "border-border bg-muted/60 text-muted-foreground",
      cardClass: "border-border bg-muted/30",
      codeClass: "border-border/80 bg-background/80 text-muted-foreground",
      accentText: "text-muted-foreground",
    };
  }

  if (info.device === "bot") {
    return {
      typeLabel: "Bot / Probe",
      Icon: Bot,
      badgeClass: "border-amber-500/35 bg-amber-500/15 text-amber-600 dark:text-amber-400",
      cardClass: "border-amber-500/30 bg-amber-500/5",
      codeClass: "border-amber-500/25 bg-amber-500/10 text-amber-900 dark:text-amber-200",
      accentText: "text-amber-600 dark:text-amber-400",
    };
  }

  if (info.device === "cli") {
    return {
      typeLabel: "CLI / API Client",
      Icon: Terminal,
      badgeClass: "border-purple-500/35 bg-purple-500/15 text-purple-600 dark:text-purple-400",
      cardClass: "border-purple-500/30 bg-purple-500/5",
      codeClass: "border-purple-500/25 bg-purple-500/10 text-purple-900 dark:text-purple-200",
      accentText: "text-purple-600 dark:text-purple-400",
    };
  }

  if (info.device === "mobile" || info.device === "tablet") {
    return {
      typeLabel: info.device === "tablet" ? "Tablet Browser" : "Mobile Browser",
      Icon: info.device === "tablet" ? Tablet : Smartphone,
      badgeClass: "border-indigo-500/35 bg-indigo-500/15 text-indigo-600 dark:text-indigo-400",
      cardClass: "border-indigo-500/30 bg-indigo-500/5",
      codeClass: "border-indigo-500/25 bg-indigo-500/10 text-indigo-900 dark:text-indigo-200",
      accentText: "text-indigo-600 dark:text-indigo-400",
    };
  }

  return {
    typeLabel: "Web Browser",
    Icon: Monitor,
    badgeClass: "border-sky-500/35 bg-sky-500/15 text-sky-600 dark:text-sky-400",
    cardClass: "border-sky-500/30 bg-sky-500/5",
    codeClass: "border-sky-500/25 bg-sky-500/10 text-sky-900 dark:text-sky-100",
    accentText: "text-sky-600 dark:text-sky-400",
  };
};

/**
 * Compact highlighted badge for table rows and live stream items, showing the parsed
 * browser/client classification with an optional highlighted raw User-Agent snippet.
 */
export function UserAgentBadge({ record, showRawSnippet = false, compact = false }) {
  const info = extractRequestBrowser(record);
  const style = getClientHighlightStyle(info);
  const Icon = style.Icon;
  const rawUa = info.userAgent || "Unknown";

  return (
    <div className="flex flex-col gap-1 min-w-0" title={rawUa}>
      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
        <span
          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap ${style.badgeClass}`}
        >
          <Icon className="h-3 w-3 shrink-0" />
          <span>{info.label}</span>
        </span>
        {!compact && info.subtitle && (
          <span className="text-[10px] text-muted-foreground whitespace-nowrap font-sans">
            {info.subtitle}
          </span>
        )}
      </div>
      {showRawSnippet && (
        <code
          className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] truncate max-w-[230px] ${style.codeClass}`}
        >
          {rawUa}
        </code>
      )}
    </div>
  );
}

/**
 * Highlighted User-Agent & client fingerprint banner for request/archive/stream inspection modals.
 */
export function UserAgentCallout({ record }) {
  const [copied, setCopied] = useState(false);

  if (!record) return null;

  const info = extractRequestBrowser(record);
  const style = getClientHighlightStyle(info);
  const Icon = style.Icon;
  const rawUa = info.userAgent || "Unknown";
  const secChUa =
    record.requestHeaders?.["sec-ch-ua"] ||
    record.requestHeaders?.["Sec-CH-UA"] ||
    "";

  const handleCopy = () => {
    navigator.clipboard.writeText(rawUa);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className={`p-3 rounded-lg border space-y-2 min-w-0 max-w-full overflow-hidden ${style.cardClass}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap text-xs">
          <Icon className={`h-3.5 w-3.5 shrink-0 ${style.accentText}`} />
          <span className={`font-semibold ${style.accentText}`}>User Agent</span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${style.badgeClass}`}
          >
            {info.label}
          </span>
          <span className="rounded border border-border/70 bg-background/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {style.typeLabel}
          </span>
          {info.subtitle && (
            <span className="rounded border border-border/70 bg-background/70 px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
              {info.subtitle}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded border transition-colors ${style.badgeClass}`}
        >
          {copied ? <CheckCircle2 className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? "Copied UA" : "Copy UA"}</span>
        </button>
      </div>

      <code
        className={`block rounded border px-2.5 py-2 font-mono text-[11px] leading-relaxed break-all select-all ${style.codeClass}`}
      >
        {rawUa}
      </code>

      {secChUa && (
        <div className="text-[10px] font-mono text-muted-foreground break-all">
          <span className="font-semibold text-foreground/80">Client Hints (Sec-CH-UA):</span> {secChUa}
        </div>
      )}
    </div>
  );
}

export default UserAgentCallout;
