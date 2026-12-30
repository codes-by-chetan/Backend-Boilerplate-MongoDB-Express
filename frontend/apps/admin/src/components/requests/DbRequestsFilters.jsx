import React from "react";
import { Link } from "react-router-dom";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select } from "../ui/select";
import { Search, ShieldCheck, ShieldAlert, RefreshCw, Archive } from "lucide-react";

export function DbRequestsFilters({
  search,
  setSearch,
  methodFilter,
  setMethodFilter,
  statusFilter,
  setStatusFilter,
  statusCodeFilter,
  setStatusCodeFilter,
  securityFilter = "",
  onSecurityFilterChange,
  suspiciousCount = 0,
  onSearchSubmit,
  onOpenAuditModal,
  onRefresh,
  loading = false,
}) {
  const isSuspiciousOnlyActive = securityFilter === "true" || securityFilter.startsWith("reason:");

  return (
    <form onSubmit={onSearchSubmit} className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 sm:w-60 min-w-[140px]">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder="Search URL, IP, origin, browser, threat..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8 h-8 text-xs"
          />
        </div>

        <Select
          value={methodFilter}
          onChange={(e) => setMethodFilter(e.target.value)}
          className="h-8 text-xs"
        >
          <option value="">All Methods</option>
          <option value="GET">GET</option>
          <option value="POST">POST</option>
          <option value="PUT">PUT</option>
          <option value="DELETE">DELETE</option>
          <option value="PATCH">PATCH</option>
        </Select>

        <Select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-8 text-xs"
        >
          <option value="">All Statuses</option>
          <option value="Successful">Successful</option>
          <option value="Failed">Failed</option>
        </Select>

        <Select
          value={statusCodeFilter}
          onChange={(e) => setStatusCodeFilter(e.target.value)}
          className="h-8 text-xs"
        >
          <option value="">All Codes</option>
          <option value="200">200 OK</option>
          <option value="201">201 Created</option>
          <option value="400">400 Bad Request</option>
          <option value="401">401 Unauthorized</option>
          <option value="403">403 Forbidden</option>
          <option value="404">404 Not Found</option>
          <option value="429">429 Rate Limited</option>
          <option value="500">500 Server Error</option>
        </Select>

        <Select
          value={securityFilter}
          onChange={(e) => onSecurityFilterChange && onSecurityFilterChange(e.target.value)}
          className={`h-8 text-xs ${
            isSuspiciousOnlyActive
              ? "border-rose-500/50 bg-rose-500/10 text-rose-600 dark:text-rose-400 font-semibold"
              : ""
          }`}
          aria-label="Filter suspicious security probes"
        >
          <option value="">All Security Levels</option>
          <option value="true">Suspicious Only ({suspiciousCount})</option>
          <option value="reason:env_honeypot_probe">Threat: .env Honeypot</option>
          <option value="reason:exploit_probe">Threat: Exploit / CMS Probe</option>
          <option value="reason:dotfile_probe">Threat: Hidden Dotfiles</option>
          <option value="reason:traversal_probe">Threat: Path Traversal</option>
          <option value="reason:restricted_static_path">Threat: Restricted Paths</option>
          <option value="reason:restricted_extension_probe">Threat: Blocked Extensions</option>
          <option value="false">Clean Traffic Only</option>
        </Select>

        <Button
          type="button"
          variant={isSuspiciousOnlyActive ? "default" : "outline"}
          size="sm"
          onClick={() =>
            onSecurityFilterChange && onSecurityFilterChange(isSuspiciousOnlyActive ? "" : "true")
          }
          className={`h-8 px-2.5 text-xs gap-1.5 ${
            isSuspiciousOnlyActive
              ? "bg-rose-600 hover:bg-rose-700 text-white border-rose-600"
              : "border-rose-500/35 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
          }`}
          title="Toggle filtering only suspicious probes and abuse scans"
        >
          <ShieldAlert className="h-3.5 w-3.5" />
          <span>Suspicious</span>
          <span
            className={`rounded-full px-1.5 py-0 text-[10px] font-mono font-bold ${
              isSuspiciousOnlyActive
                ? "bg-white/20 text-white"
                : "bg-rose-500/15 text-rose-600 dark:text-rose-400"
            }`}
          >
            {suspiciousCount}
          </span>
        </Button>

        <Button type="submit" size="sm" className="h-8 text-xs">
          Filter
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/archive-explorer"
          className="h-8 px-2.5 sm:px-3 rounded-md text-xs gap-1.5 flex items-center border border-primary/30 text-primary hover:bg-primary/10 transition-colors"
          title="Open Log Archives & MongoDB Query Engine"
        >
          <Archive className="h-3.5 w-3.5" />
          <span><span className="hidden sm:inline">Cold </span>Archives & Query</span>
        </Link>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenAuditModal}
          className="h-8 px-2.5 sm:px-3 text-xs gap-1.5 text-purple-600 dark:text-purple-400 border-purple-500/30 hover:bg-purple-500/10 hover:border-purple-500/60"
          title="View immutable security decryption audit trail"
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>Decryption Audits</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onRefresh}
          disabled={loading}
          className="h-8 px-2.5 sm:px-3 text-xs gap-1.5"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </Button>
      </div>
    </form>
  );
}

export default DbRequestsFilters;
