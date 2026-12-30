import React from "react";
import { Dialog, DialogHeader, DialogTitle, DialogDescription } from "../ui/dialog";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { JsonViewer } from "../common/JsonViewer";
import { ErrorDetailsCallout } from "../common/ErrorDetailsCallout";
import { UserAgentCallout } from "../common/UserAgentHighlight";
import { SuspiciousBadge, SuspiciousCallout } from "../common/SuspiciousBadge";
import {
  IpHistoryPanel,
  IpHistoryTriggerButton,
  extractRequestClientIp,
  useIpHistory,
} from "../common/IpHistoryPanel";
import { KeyRound, Loader2, Clock } from "lucide-react";
import { getMethodVariant, getStatusVariant } from "../requests/DbRequestsTable";
import { extractRequestBrowser, extractRequestOrigin, formatRequestDuration } from "../../lib/utils";

export function RequestInspectModal({
  selectedRow,
  isOpen,
  onClose,
  hasEncryptedFields,
  onOpenReasonModal,
  onSelectRow,
  decrypting = false,
}) {
  const clientIp = extractRequestClientIp(selectedRow);
  const ipHistory = useIpHistory(clientIp);

  if (!selectedRow) return null;

  const method = selectedRow.requestMethod || selectedRow.method || "GET";
  const status = selectedRow.responseStatus || selectedRow.statusCode || 200;
  const browserInfo = extractRequestBrowser(selectedRow);
  const origin = extractRequestOrigin(selectedRow);
  const duration = formatRequestDuration(selectedRow);

  return (
    <Dialog open={isOpen} onClose={onClose} className="max-w-3xl">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 flex-wrap min-w-0">
          <Badge variant={getMethodVariant(method)} className="shrink-0">
            {method}
          </Badge>
          <span className="font-mono text-xs sm:text-sm break-all min-w-0 flex-1">{selectedRow.requestUrl || selectedRow.url}</span>
          {duration.ms !== null && (
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-mono font-semibold shrink-0 ${duration.badgeClass}`}
              title={`Processing time: ${duration.label}`}
            >
              <Clock className="h-3 w-3 shrink-0" />
              <span>{duration.shortLabel}</span>
            </span>
          )}
          <Badge variant={getStatusVariant(status)} className="shrink-0">
            {status}
          </Badge>
          <SuspiciousBadge record={selectedRow} compact />
        </DialogTitle>
        <DialogDescription className="break-all text-xs">
          Database record ID: {selectedRow._id} | Recorded at {new Date(selectedRow.createdAt || selectedRow.timestamp).toLocaleString()}
        </DialogDescription>
        {hasEncryptedFields && hasEncryptedFields(selectedRow) && (
          <div className="pt-2">
            <Button
              variant="outline"
              size="sm"
              onClick={onOpenReasonModal}
              disabled={decrypting}
              className="h-7 text-[11px] gap-1.5 text-purple-600 dark:text-purple-400 border-purple-500/30 bg-purple-500/10 hover:bg-purple-500/20"
            >
              {decrypting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <KeyRound className="h-3.5 w-3.5" />
              )}
              <span>{decrypting ? "Decrypting Payload..." : "Decrypt Confidential Fields (Master Key)"}</span>
            </Button>
          </div>
        )}
      </DialogHeader>

      <div className="space-y-4 py-3">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="p-2 rounded bg-muted/40 border border-border">
            <span className="text-muted-foreground block text-[10px] uppercase font-bold">Duration</span>
            <span className="font-mono font-semibold block truncate" title={duration.label}>
              {duration.ms !== null ? duration.label : "Not recorded"}
            </span>
          </div>
          <div className="p-2 rounded bg-muted/40 border border-border">
            <span className="text-muted-foreground block text-[10px] uppercase font-bold">Status</span>
            <span className="font-mono font-semibold">{selectedRow.requestStatus || "Completed"}</span>
          </div>
          <div className="p-2 rounded bg-muted/40 border border-border">
            <span className="text-muted-foreground block text-[10px] uppercase font-bold">Origin</span>
            <span className="font-mono font-semibold truncate block" title={origin}>{origin}</span>
          </div>
          <div className="p-2 rounded bg-muted/40 border border-border" title={browserInfo.userAgent || browserInfo.label}>
            <span className="text-muted-foreground block text-[10px] uppercase font-bold">Browser</span>
            <span className="font-mono font-semibold truncate block">{browserInfo.label}</span>
            {browserInfo.subtitle && (
              <span className="text-[10px] text-muted-foreground truncate block">{browserInfo.subtitle}</span>
            )}
          </div>
          <div className="p-2 rounded bg-muted/40 border border-border sm:col-span-2">
            <span className="text-muted-foreground block text-[10px] uppercase font-bold">Client IP</span>
            <div className="flex items-center justify-between gap-1.5 mt-0.5 flex-wrap">
              <span className="font-mono font-semibold truncate">{clientIp || "Unknown"}</span>
              <IpHistoryTriggerButton
                ip={clientIp}
                open={ipHistory.open}
                loading={ipHistory.loading}
                onClick={ipHistory.toggle}
              />
            </div>
          </div>
          <div className="p-2 rounded bg-muted/40 border border-border">
            <span className="text-muted-foreground block text-[10px] uppercase font-bold">User</span>
            <span className="font-mono font-semibold truncate block">
              {selectedRow.user?.email || "Guest"}
            </span>
          </div>
          <div className="p-2 rounded bg-muted/40 border border-border">
            <span className="text-muted-foreground block text-[10px] uppercase font-bold">Type</span>
            <span className="font-mono font-semibold truncate block">
              {selectedRow.requestType || "REST"}
            </span>
          </div>
        </div>

        <SuspiciousCallout record={selectedRow} />

        <UserAgentCallout record={selectedRow} />

        <IpHistoryPanel
          history={ipHistory}
          currentRequestId={selectedRow._id}
          onInspectLog={onSelectRow}
        />

        <ErrorDetailsCallout row={selectedRow} />

        {selectedRow.requestBody && (
          <JsonViewer data={selectedRow.requestBody} title="Request Body Payload" />
        )}

        {selectedRow.responseBody && (
          <JsonViewer data={selectedRow.responseBody} title="Response Body Payload" />
        )}

        {selectedRow.requestHeaders && (
          <JsonViewer data={selectedRow.requestHeaders} title="Request Headers" />
        )}

        <JsonViewer data={selectedRow} title="Complete Document from MongoDB" />
      </div>
    </Dialog>
  );
}

export default RequestInspectModal;
