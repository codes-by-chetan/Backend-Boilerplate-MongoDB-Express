import React from "react";
import { Link } from "react-router-dom";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  Sun,
  Moon,
  Activity,
  Radio,
  ExternalLink,
  LogOut,
  LogIn,
  Shield,
} from "lucide-react";

export function Header({
  theme,
  onToggleTheme,
  token,
  currentUser,
  onOpenLogin,
  onLogout,
  socketConnected,
  inFlightRequests,
}) {
  return (
    <header className="sticky top-0 z-40 w-full border-b border-border/70 bg-background/80 backdrop-blur-md transition-colors">
      <div className="w-full max-w-[1720px] 2xl:max-w-[1850px] mx-auto px-3 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-2 min-w-0">
        {/* Logo / Title */}
        <Link to="/stream" className="flex items-center gap-2 sm:gap-3 hover:opacity-90 transition-opacity select-none min-w-0 shrink">
          <div className="flex items-center justify-center h-8 w-8 rounded-lg bg-primary/10 border border-primary/20 text-primary shrink-0">
            <Shield className="h-4 w-4" />
          </div>
          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <h1 className="font-bold text-xs sm:text-sm tracking-tight truncate m-0">Express Sentinel</h1>
              <span className="text-[9px] sm:text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 hidden xs:inline-flex">
                Observability
              </span>
            </div>
            <span className="text-[10px] text-muted-foreground hidden sm:inline truncate">
              Real-Time Metrics, Audit Logs & Time-Machine
            </span>
          </div>
        </Link>

        {/* Live Status Indicators & Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          {/* Socket Connection Badge */}
          <div
            className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-full border border-border bg-card text-[11px] shadow-sm select-none"
            title={
              !token
                ? "Sign in required for authenticated admin telemetry"
                : socketConnected
                  ? "Real-Time WebSocket: Live Connected"
                  : "Connecting to telemetry server..."
            }
          >
            <span
              className={`h-2 w-2 rounded-full shrink-0 ${
                !token ? "bg-amber-500" : socketConnected ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
              }`}
            />
            <span className="font-medium text-muted-foreground hidden sm:inline">
              {!token ? "Sign In Required" : socketConnected ? "Live Connected" : "Connecting..."}
            </span>
            <span className="font-medium text-muted-foreground text-[10px] sm:hidden">
              {!token ? "Guest" : socketConnected ? "Live" : "Offline"}
            </span>
          </div>

          {/* In-Flight Requests Counter */}
          {inFlightRequests > 0 && (
            <div className="flex items-center gap-1 px-2 py-1 rounded-full border border-primary/30 bg-primary/10 text-primary text-[11px] font-semibold animate-pulse select-none">
              <Activity className="h-3 w-3 shrink-0" />
              <span>{inFlightRequests}</span>
              <span className="hidden sm:inline"> in-flight</span>
            </div>
          )}

          {/* Log Viewer in-app route */}
          <Link
            to="/log-viewer?recent=true"
            className="hidden md:flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors px-2 py-1 rounded hover:bg-muted/50"
            title="Open real-time raw logs viewer"
          >
            <span>Raw Logs</span>
            <ExternalLink className="h-3 w-3" />
          </Link>

          {/* Theme Toggle */}
          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleTheme}
            className="h-8 w-8 text-muted-foreground hover:text-foreground shrink-0"
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>

          {/* Admin User Badge */}
          {token && currentUser && (
            <div className="hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-primary/30 bg-primary/10 text-[11px] text-primary font-medium max-w-[220px] truncate">
              <Shield className="h-3 w-3 shrink-0" />
              <span className="truncate">Admin: {currentUser.email || currentUser.userName || "Authenticated"}</span>
            </div>
          )}

          {/* Auth Button */}
          {token ? (
            <Button
              variant="outline"
              size="sm"
              onClick={onLogout}
              className="h-8 px-2 sm:px-2.5 gap-1.5 text-xs text-rose-600 dark:text-rose-400 hover:border-rose-500/50 shrink-0"
              title="Sign out of Admin Session"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </Button>
          ) : (
            <Button
              variant="default"
              size="sm"
              onClick={onOpenLogin}
              className="h-8 px-2.5 sm:px-3 gap-1.5 text-xs shrink-0"
              title="Admin Sign In"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign In</span>
              <span className="sm:hidden">Login</span>
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}
