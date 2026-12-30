import React, { useState, useMemo } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Badge } from "../ui/badge";
import { Card, CardHeader, CardTitle, CardContent } from "../ui/card";
import { Dialog, DialogHeader, DialogTitle, DialogDescription } from "../ui/dialog";
import { JsonViewer } from "../common/JsonViewer";
import { ErrorDetailsCallout } from "../common/ErrorDetailsCallout";
import { UserAgentBadge, UserAgentCallout } from "../common/UserAgentHighlight";
import { SuspiciousBadge, SuspiciousCallout } from "../common/SuspiciousBadge";
import {
  IpHistoryPanel,
  IpHistoryTriggerButton,
  extractRequestClientIp,
  useIpHistory,
} from "../common/IpHistoryPanel";
import { extractRequestBrowser, extractRequestOrigin, formatRequestDuration, classifySuspiciousRecord } from "../../lib/utils";
import {
  Play,
  Pause,
  Trash2,
  Search,
  Radio,
  Clock,
  ShieldAlert,
} from "lucide-react";

export function StreamView({
  liveStream,
  streamPaused,
  onTogglePause,
  onClear,
  socketConnected,
}) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedRequest, setSelectedRequest] = useState(null);
  const selectedClientIp = extractRequestClientIp(selectedRequest);
  const ipHistory = useIpHistory(selectedClientIp);

  const suspiciousStreamCount = useMemo(
    () => liveStream.filter((item) => classifySuspiciousRecord(item).isSuspicious).length,
    [liveStream]
  );

  const filteredStream = useMemo(() => {
    return liveStream.filter((item) => {
      const threat = classifySuspiciousRecord(item);
      const q = search.trim().toLowerCase();
      const matchesSearch =
        !q ||
        item.path?.toLowerCase().includes(q) ||
        item.method?.toLowerCase().includes(q) ||
        item.ip?.toLowerCase().includes(q) ||
        item.origin?.toLowerCase().includes(q) ||
        item.browser?.toLowerCase().includes(q) ||
        item.userAgent?.toLowerCase().includes(q) ||
        threat.label.toLowerCase().includes(q) ||
        String(item.statusCode).includes(q);

      const status = Number(item.statusCode);
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "suspicious" && threat.isSuspicious) ||
        (statusFilter === "2xx" && status >= 200 && status < 300) ||
        (statusFilter === "3xx" && status >= 300 && status < 400) ||
        (statusFilter === "4xx" && status >= 400 && status < 500) ||
        (statusFilter === "5xx" && status >= 500);

      return matchesSearch && matchesStatus;
    });
  }, [liveStream, search, statusFilter]);

  const getMethodVariant = (method = "GET") => {
    const m = method.toLowerCase();
    if (["get", "post", "put", "patch", "delete"].includes(m)) return m;
    return "default";
  };

  const getStatusVariant = (status) => {
    const s = Number(status);
    if (s >= 200 && s < 300) return "success";
    if (s >= 300 && s < 400) return "info";
    if (s >= 400 && s < 500) return "warning";
    if (s >= 500) return "destructive";
    return "secondary";
  };

  return (
    <div className="space-y-4">
      {/* Control Toolbar */}
      <Card className="p-4">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <Button
              variant={streamPaused ? "default" : "outline"}
              size="sm"
              onClick={onTogglePause}
              className="gap-1.5 text-xs"
            >
              {streamPaused ? (
                <>
                  <Play className="h-3.5 w-3.5 text-emerald-500" />
                  <span>Resume Stream</span>
                </>
              ) : (
                <>
                  <Pause className="h-3.5 w-3.5 text-amber-500" />
                  <span>Pause Stream</span>
                </>
              )}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={onClear}
              className="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear</span>
            </Button>

            <span className="text-xs text-muted-foreground ml-2 hidden sm:inline">
              Buffer: <strong className="text-foreground">{liveStream.length}</strong> items
            </span>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto flex-wrap sm:flex-nowrap min-w-0">
            <div className="relative flex-1 min-w-[140px] sm:w-64">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Filter path, method, IP..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8 h-8 text-xs"
              />
            </div>

            <div className="flex items-center gap-1 border border-border rounded-md p-0.5 bg-muted/30 shrink-0 flex-wrap">
              {["all", "2xx", "4xx", "5xx", "suspicious"].map((s) => {
                const isSuspTab = s === "suspicious";
                const isActive = statusFilter === s;
                return (
                  <button
                    key={s}
                    onClick={() => setStatusFilter(s)}
                    className={`px-2 py-1 rounded text-[11px] font-medium transition-colors inline-flex items-center gap-1 ${
                      isActive
                        ? isSuspTab
                          ? "bg-rose-600 text-white shadow-sm font-semibold"
                          : "bg-background text-foreground shadow-sm font-semibold"
                        : isSuspTab
                          ? "text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
                          : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {isSuspTab && <ShieldAlert className="h-3 w-3" />}
                    <span>{s.toUpperCase()}</span>
                    {isSuspTab && suspiciousStreamCount > 0 && (
                      <span className="font-mono text-[10px]">({suspiciousStreamCount})</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </Card>

      {/* Stream List / Table */}
      <Card>
        <CardHeader className="p-4 border-b border-border flex flex-row items-center justify-between">
          <div className="flex items-center gap-2">
            <Radio className={`h-4 w-4 ${socketConnected ? "text-emerald-500 animate-pulse" : "text-muted-foreground"}`} />
            <CardTitle className="text-sm font-semibold">Real-Time Ingestion Pipe</CardTitle>
          </div>
          <span className="text-xs text-muted-foreground font-mono">
            WebSocket /socket.io
          </span>
        </CardHeader>
        <CardContent className="p-0">
          {filteredStream.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground">
              <Radio className="h-8 w-8 mx-auto mb-2 opacity-30 animate-pulse" />
              <p className="text-sm font-medium">Awaiting incoming telemetry events...</p>
              <p className="text-xs mt-1">Trigger any API request to see it streamed live here.</p>
            </div>
          ) : (
            <div className="divide-y divide-border/60 max-h-[600px] overflow-y-auto">
              {filteredStream.map((item, idx) => {
                const threat = classifySuspiciousRecord(item);
                return (
                  <div
                    key={item._id || item.requestId || idx}
                    onClick={() => setSelectedRequest(item)}
                    className={`flex items-center justify-between p-2.5 sm:p-3 px-3 sm:px-4 cursor-pointer transition-colors text-xs font-mono group min-w-0 gap-2 ${
                      threat.isSuspicious
                        ? "bg-rose-500/[0.06] hover:bg-rose-500/[0.11] border-l-2 border-l-rose-500"
                        : "hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center gap-2 overflow-hidden min-w-0 flex-1">
                      <Badge variant={getMethodVariant(item.method)} className="shrink-0 text-[10px] px-1.5 py-0">
                        {item.method || "GET"}
                      </Badge>
                      <Badge variant={getStatusVariant(item.statusCode)} className="shrink-0 text-[10px] px-1.5 py-0">
                        {item.statusCode || 200}
                      </Badge>
                      <SuspiciousBadge record={item} compact />
                      <span className="font-semibold text-foreground truncate min-w-0 flex-1">
                        {item.path || item.url || "/"}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 sm:gap-4 text-muted-foreground shrink-0 text-[10px] sm:text-[11px]">
                      <div className="hidden lg:block">
                        <UserAgentBadge record={item} compact />
                      </div>
                      <span className="hidden xl:inline font-mono max-w-[140px] truncate" title={extractRequestOrigin(item)}>
                        {extractRequestOrigin(item)}
                      </span>
                      <span className="hidden md:inline font-mono">{item.ip || "Unknown"}</span>
                      <span className="flex items-center gap-1 font-semibold text-foreground">
                        <Clock className="h-3 w-3 text-muted-foreground" />
                        {(() => {
                          const dur = formatRequestDuration(item);
                          return dur.ms !== null ? dur.shortLabel : "< 1ms";
                        })()}
                      </span>
                      <span className="text-[10px] hidden xs:inline">
                        {new Date(item.timestamp || Date.now()).toLocaleTimeString()}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Detail Inspector Modal */}
      {selectedRequest && (() => {
        const streamBrowser = extractRequestBrowser(selectedRequest);
        const streamOrigin = extractRequestOrigin(selectedRequest);
        const streamDuration = formatRequestDuration(selectedRequest);
        return (
        <Dialog open={!!selectedRequest} onClose={() => setSelectedRequest(null)} className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 flex-wrap min-w-0">
              <Badge variant={getMethodVariant(selectedRequest.method)} className="shrink-0">
                {selectedRequest.method}
              </Badge>
              <span className="font-mono text-xs sm:text-sm break-all min-w-0 flex-1">{selectedRequest.path || selectedRequest.url}</span>
              {streamDuration.ms !== null && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-mono font-semibold shrink-0 ${streamDuration.badgeClass}`}
                  title={`Processing time: ${streamDuration.label}`}
                >
                  <Clock className="h-3 w-3 shrink-0" />
                  <span>{streamDuration.shortLabel}</span>
                </span>
              )}
              <Badge variant={getStatusVariant(selectedRequest.statusCode)} className="shrink-0">
                {selectedRequest.statusCode}
              </Badge>
              <SuspiciousBadge record={selectedRequest} compact />
            </DialogTitle>
            <DialogDescription>
              Telemetry captured at {new Date(selectedRequest.timestamp || Date.now()).toLocaleString()}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-3">
            {/* Quick stats grid */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
              <div className="p-2 rounded bg-muted/40 border border-border">
                <span className="text-muted-foreground block text-[10px] uppercase font-bold">Duration</span>
                <span className="font-mono font-semibold block truncate" title={streamDuration.label}>
                  {streamDuration.ms !== null ? streamDuration.label : "0 ms"}
                </span>
              </div>
              <div className="p-2 rounded bg-muted/40 border border-border">
                <span className="text-muted-foreground block text-[10px] uppercase font-bold">Origin</span>
                <span className="font-mono font-semibold truncate block" title={streamOrigin}>
                  {streamOrigin}
                </span>
              </div>
              <div className="p-2 rounded bg-muted/40 border border-border" title={streamBrowser.userAgent || streamBrowser.label}>
                <span className="text-muted-foreground block text-[10px] uppercase font-bold">Browser</span>
                <span className="font-mono font-semibold truncate block">{streamBrowser.label}</span>
                {streamBrowser.subtitle && (
                  <span className="text-[10px] text-muted-foreground truncate block">{streamBrowser.subtitle}</span>
                )}
              </div>
              <div className="p-2 rounded bg-muted/40 border border-border">
                <span className="text-muted-foreground block text-[10px] uppercase font-bold">Client IP</span>
                <div className="flex items-center justify-between gap-1.5 mt-0.5 flex-wrap">
                  <span className="font-mono font-semibold truncate">{selectedClientIp || "Unknown"}</span>
                  <IpHistoryTriggerButton
                    ip={selectedClientIp}
                    open={ipHistory.open}
                    loading={ipHistory.loading}
                    onClick={ipHistory.toggle}
                  />
                </div>
              </div>
              <div className="p-2 rounded bg-muted/40 border border-border">
                <span className="text-muted-foreground block text-[10px] uppercase font-bold">Status Code</span>
                <span className="font-mono font-semibold">{selectedRequest.statusCode}</span>
              </div>
              <div className="p-2 rounded bg-muted/40 border border-border">
                <span className="text-muted-foreground block text-[10px] uppercase font-bold">Result</span>
                <span className="font-mono font-semibold">{selectedRequest.isError ? "Failed" : "Successful"}</span>
              </div>
            </div>

            <SuspiciousCallout record={selectedRequest} />

            <UserAgentCallout record={selectedRequest} />

            <IpHistoryPanel
              history={ipHistory}
              currentRequestId={selectedRequest._id}
              onInspectLog={(doc) =>
                setSelectedRequest({
                  ...doc,
                  method: doc.requestMethod || doc.method,
                  path: doc.requestUrl || doc.url,
                  statusCode: doc.responseStatus ?? doc.statusCode,
                  ip: extractRequestClientIp(doc) || selectedClientIp,
                  timestamp: doc.createdAt || doc.timestamp,
                })
              }
            />

            <ErrorDetailsCallout row={selectedRequest} />

            {/* Request Payload */}
            {selectedRequest.requestBody && (
              <JsonViewer data={selectedRequest.requestBody} title="Request Body Payload" />
            )}

            {/* Response Payload */}
            {selectedRequest.responseBody && (
              <JsonViewer data={selectedRequest.responseBody} title="Response Body Payload" />
            )}

            {/* Full raw telemetry object */}
            <JsonViewer data={selectedRequest} title="Complete Telemetry Object" />
          </div>
        </Dialog>
        );
      })()}
    </div>
  );
}
