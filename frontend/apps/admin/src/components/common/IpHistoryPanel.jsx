import React, { useState, useEffect, useCallback } from "react";
import { api } from "../../api/client";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { JsonViewer } from "./JsonViewer";
import { getMethodVariant, getStatusVariant } from "../requests/DbRequestsTable";
import { extractRequestOrigin, formatRequestDuration } from "../../lib/utils";
import { UserAgentBadge } from "./UserAgentHighlight";
import { SuspiciousBadge } from "./SuspiciousBadge";
import {
  History,
  Loader2,
  RefreshCw,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Archive,
  AlertTriangle,
  ExternalLink,
} from "lucide-react";

/**
 * Extracts the primary client IP string from any request telemetry, MongoDB log,
 * or archived log document.
 */
export function extractRequestClientIp(record) {
  if (!record) return null;
  const candidate =
    record.ip ||
    (typeof record.ipAddress === "object" && record.ipAddress !== null
      ? record.ipAddress.clientIp || record.ipAddress.reqIP || record.ipAddress.xRealIp
      : typeof record.ipAddress === "string"
        ? record.ipAddress
        : null);

  if (!candidate || typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.toLowerCase() === "unknown") return null;
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

const matchesRecordIp = (doc, targetIp) => {
  if (!doc || !targetIp) return false;
  const normalizedTarget = targetIp.startsWith("::ffff:") ? targetIp.slice(7) : targetIp;
  const ipObj = doc.ipAddress;
  if (!ipObj) return false;
  if (typeof ipObj === "string") {
    return ipObj === normalizedTarget || ipObj === targetIp;
  }
  const fields = [ipObj.clientIp, ipObj.reqIP, ipObj.xRealIp, ipObj.cfConnectingIp];
  if (fields.some((val) => val === targetIp || val === normalizedTarget)) return true;
  if (typeof ipObj.xForwardedFor === "string") {
    return ipObj.xForwardedFor
      .split(",")
      .map((s) => s.trim())
      .some((hop) => hop === targetIp || hop === normalizedTarget);
  }
  return false;
};

/**
 * Manages querying previous DB and optional archived requests for an inspected IP.
 */
export function useIpHistory(ip) {
  const [open, setOpen] = useState(false);
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [statusGroup, setStatusGroup] = useState("");
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0, limit: 10 });
  const [archiveState, setArchiveState] = useState({ loading: false, searched: false, datesChecked: 0, logs: [], error: "" });

  // Reset panel state whenever switching to a different inspected IP
  useEffect(() => {
    setOpen(false);
    setLogs([]);
    setError("");
    setStatusGroup("");
    setPagination({ page: 1, totalPages: 1, total: 0, limit: 10 });
    setArchiveState({ loading: false, searched: false, datesChecked: 0, logs: [], error: "" });
  }, [ip]);

  const fetchDbHistory = useCallback(
    async (page = 1, nextStatusGroup = statusGroup) => {
      if (!ip) return;
      setLoading(true);
      setError("");
      try {
        const params = {
          ip,
          page,
          limit: 10,
          sortBy: "createdAt",
          order: "desc",
          ...(nextStatusGroup && { statusGroup: nextStatusGroup }),
        };
        const res = await api.getDbRequestLogs(params);
        const data = res.data || res;
        setLogs(data.logs || []);
        const pag = data.pagination || {};
        setPagination({
          page: pag.page || page,
          limit: pag.limit || 10,
          total: pag.total ?? (data.logs?.length || 0),
          totalPages: pag.totalPages || 1,
        });
      } catch (err) {
        setError(err.message || "Failed to query request history for this IP");
      } finally {
        setLoading(false);
      }
    },
    [ip, statusGroup]
  );

  const toggle = useCallback(() => {
    if (!ip) return;
    setOpen((prev) => {
      const nextOpen = !prev;
      if (nextOpen) {
        fetchDbHistory(1, statusGroup);
      }
      return nextOpen;
    });
  }, [ip, fetchDbHistory, statusGroup]);

  const changeStatusGroup = useCallback(
    (group) => {
      setStatusGroup(group);
      fetchDbHistory(1, group);
    },
    [fetchDbHistory]
  );

  const searchArchives = useCallback(async () => {
    if (!ip) return;
    setArchiveState({ loading: true, searched: true, datesChecked: 0, logs: [], error: "" });
    try {
      const listRes = await api.listArchives();
      const archives = listRes.data?.archives || [];
      const recentDates = archives.slice(0, 5).map((a) => a.date).filter(Boolean);

      if (recentDates.length === 0) {
        setArchiveState({ loading: false, searched: true, datesChecked: 0, logs: [], error: "" });
        return;
      }

      const settled = await Promise.allSettled(
        recentDates.map((date) =>
          api.queryArchiveLogs({
            date,
            search: ip,
            sort: { createdAt: -1 },
            page: 1,
            limit: 50,
          })
        )
      );

      const matched = [];
      for (const r of settled) {
        if (r.status === "fulfilled") {
          const batch = r.value?.data?.logs || [];
          for (const doc of batch) {
            if (matchesRecordIp(doc, ip)) {
              matched.push(doc);
            }
          }
        }
      }

      matched.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      setArchiveState({
        loading: false,
        searched: true,
        datesChecked: recentDates.length,
        logs: matched,
        error: "",
      });
    } catch (err) {
      setArchiveState({
        loading: false,
        searched: true,
        datesChecked: 0,
        logs: [],
        error: err.message || "Failed to search GitHub archives",
      });
    }
  }, [ip]);

  return {
    ip,
    open,
    setOpen,
    logs,
    loading,
    error,
    statusGroup,
    pagination,
    archiveState,
    toggle,
    fetchDbHistory,
    changeStatusGroup,
    searchArchives,
  };
}

/**
 * Compact button displayed right next to a Client IP address to look up its request history.
 */
export function IpHistoryTriggerButton({ ip, open, loading, onClick, className = "" }) {
  return (
    <Button
      type="button"
      variant={open ? "default" : "outline"}
      size="sm"
      disabled={!ip || loading}
      onClick={onClick}
      title={ip ? `Query previous requests made by ${ip}` : "Client IP unavailable"}
      className={`h-6 px-2 text-[10px] gap-1 shrink-0 ${className}`}
    >
      {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <History className="h-3 w-3" />}
      <span>{open ? "Hide History" : "Past Requests"}</span>
    </Button>
  );
}

/**
 * Expandable inline panel listing previous MongoDB and archived requests from an IP address.
 */
export function IpHistoryPanel({ history, currentRequestId, onInspectLog }) {
  const [expandedRowKey, setExpandedRowKey] = useState(null);
  const [sourceTab, setSourceTab] = useState("db"); // "db" | "archive"

  useEffect(() => {
    setExpandedRowKey(null);
    setSourceTab("db");
  }, [history?.ip]);

  if (!history?.open || !history?.ip) return null;

  const {
    ip,
    logs,
    loading,
    error,
    statusGroup,
    pagination,
    archiveState,
    fetchDbHistory,
    changeStatusGroup,
    searchArchives,
    setOpen,
  } = history;

  const activeRows = sourceTab === "archive" ? archiveState.logs : logs;

  return (
    <div className="rounded-lg border border-border bg-muted/20 overflow-hidden animate-in fade-in duration-150">
      {/* Header */}
      <div className="px-3 py-2.5 bg-muted/50 border-b border-border flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <History className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="text-xs font-semibold text-foreground">
            Request History for <span className="font-mono text-primary">{ip}</span>
          </span>
          <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
            {pagination.total} DB match{pagination.total === 1 ? "" : "es"}
          </Badge>
          {archiveState.searched && (
            <Badge variant="info" className="text-[10px] px-1.5 py-0">
              {archiveState.logs.length} archived
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {sourceTab === "db" && (
            <div className="flex items-center gap-1 mr-1">
              {[
                { key: "", label: "All" },
                { key: "2xx", label: "2xx" },
                { key: "4xx", label: "4xx" },
                { key: "5xx", label: "5xx" },
              ].map((pill) => (
                <button
                  key={pill.key || "all"}
                  type="button"
                  onClick={() => changeStatusGroup(pill.key)}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium border transition-colors ${
                    statusGroup === pill.key
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-background text-muted-foreground border-border hover:text-foreground"
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          )}

          <Button
            type="button"
            variant={sourceTab === "archive" ? "default" : "outline"}
            size="sm"
            onClick={() => {
              if (!archiveState.searched && !archiveState.loading) {
                searchArchives();
              }
              setSourceTab((prev) => (prev === "archive" ? "db" : "archive"));
            }}
            disabled={archiveState.loading}
            className="h-6 px-2 text-[10px] gap-1"
            title="Scan recent GitHub archive snapshots for this IP"
          >
            {archiveState.loading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Archive className="h-3 w-3" />
            )}
            <span>
              {sourceTab === "archive"
                ? "Show Live DB"
                : archiveState.searched
                  ? `Archives (${archiveState.logs.length})`
                  : "Check Archives"}
            </span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              sourceTab === "archive" ? searchArchives() : fetchDbHistory(pagination.page, statusGroup)
            }
            disabled={loading || archiveState.loading}
            className="h-6 w-6 p-0"
            title="Refresh IP history"
          >
            <RefreshCw className={`h-3 w-3 ${loading || archiveState.loading ? "animate-spin" : ""}`} />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
            className="h-6 w-6 p-0"
            title="Close IP history"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Body */}
      {(error || (sourceTab === "archive" && archiveState.error)) && (
        <div className="m-2.5 p-2.5 rounded border border-destructive/30 bg-destructive/10 text-destructive text-xs flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{sourceTab === "archive" ? archiveState.error : error}</span>
        </div>
      )}

      {(loading && sourceTab === "db") || (archiveState.loading && sourceTab === "archive") ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          <span>
            {sourceTab === "archive"
              ? "Querying recent GitHub archives for IP..."
              : `Querying previous requests from ${ip}...`}
          </span>
        </div>
      ) : activeRows.length === 0 ? (
        <div className="py-6 px-3 text-center text-xs text-muted-foreground space-y-2">
          <p>
            {sourceTab === "archive"
              ? `No requests matched ${ip} across ${archiveState.datesChecked} recent archive snapshot(s).`
              : `No logged requests matched ${ip}${statusGroup ? ` with ${statusGroup.toUpperCase()} status` : ""} in MongoDB.`}
          </p>
        </div>
      ) : (
        <div className="max-h-72 overflow-y-auto divide-y divide-border/60">
          {activeRows.map((row, idx) => {
            const rowKey = row._id || `${row.createdAt}-${idx}`;
            const isExpanded = expandedRowKey === rowKey;
            const isCurrent = Boolean(currentRequestId && row._id && row._id === currentRequestId);
            const method = row.requestMethod || row.method || "GET";
            const status = row.responseStatus ?? row.statusCode ?? 200;
            const origin = extractRequestOrigin(row);
            const duration = formatRequestDuration(row);

            return (
              <div key={rowKey} className="text-xs">
                <div
                  onClick={() => setExpandedRowKey(isExpanded ? null : rowKey)}
                  className="px-3 py-2 flex items-center justify-between gap-2 hover:bg-muted/40 cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <Badge variant={getMethodVariant(method)} className="shrink-0 text-[10px] px-1.5 py-0">
                      {method}
                    </Badge>
                    <Badge variant={getStatusVariant(status)} className="shrink-0 text-[10px] px-1.5 py-0">
                      {status}
                    </Badge>
                    <SuspiciousBadge record={row} compact />
                    <span className="font-mono text-[11px] truncate min-w-0 flex-1 text-foreground">
                      {row.requestUrl || row.url || "/"}
                    </span>
                    {isCurrent && (
                      <Badge variant="outline" className="text-[9px] px-1 py-0 shrink-0 border-primary/40 text-primary">
                        Current
                      </Badge>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0 text-[10px] text-muted-foreground">
                    {duration.ms !== null && (
                      <span className="font-mono font-semibold text-foreground" title={duration.label}>
                        {duration.shortLabel}
                      </span>
                    )}
                    <span className="hidden sm:inline">
                      {row.createdAt ? new Date(row.createdAt).toLocaleString() : "-"}
                    </span>
                    {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </div>
                </div>

                {isExpanded && (
                  <div className="px-3 pb-3 pt-1.5 bg-muted/20 border-t border-border/40 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="text-muted-foreground font-mono">
                        Status: <strong className="text-foreground">{row.requestStatus || "Completed"}</strong>
                        {" • "}
                        Origin: <strong className="text-foreground">{origin}</strong>
                        {" • "}
                        User: <strong className="text-foreground">{row.user?.email || "Guest"}</strong>
                      </span>
                      {onInspectLog && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspectLog(row);
                          }}
                          className="h-6 px-2 text-[10px] gap-1"
                        >
                          <ExternalLink className="h-3 w-3" />
                          <span>Open Full Record</span>
                        </Button>
                      )}
                    </div>
                    <UserAgentBadge record={row} showRawSnippet />
                    {row.errors && (
                      <div className="p-2 rounded border border-destructive/30 bg-destructive/10 text-destructive text-[11px] font-mono">
                        {row.errors}
                      </div>
                    )}
                    {row.responseBody && <JsonViewer data={row.responseBody} title="Response Body" />}
                    {row.requestBody && Object.keys(row.requestBody).length > 0 && (
                      <JsonViewer data={row.requestBody} title="Request Body" />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* DB Pagination */}
      {sourceTab === "db" && pagination.totalPages > 1 && (
        <div className="px-3 py-2 bg-muted/30 border-t border-border flex items-center justify-between text-[11px] text-muted-foreground">
          <span>
            Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
          </span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pagination.page <= 1 || loading}
              onClick={() => fetchDbHistory(pagination.page - 1, statusGroup)}
              className="h-6 px-2 text-[10px] gap-1"
            >
              <ChevronLeft className="h-3 w-3" />
              <span>Prev</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pagination.page >= pagination.totalPages || loading}
              onClick={() => fetchDbHistory(pagination.page + 1, statusGroup)}
              className="h-6 px-2 text-[10px] gap-1"
            >
              <span>Next</span>
              <ChevronRight className="h-3 w-3" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
