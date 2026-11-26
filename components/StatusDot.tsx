import type { LiveStatus } from "@/hooks/useLiveTicks";

const LABELS: Record<LiveStatus, string> = {
  connecting: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
  stale: "Stale",
};

const HINTS: Record<LiveStatus, string> = {
  connecting: "Connecting to the live price stream",
  live: "Receiving live prices",
  reconnecting: "Live stream interrupted; reconnecting",
  stale: "Connected, but the price source has no fresh data",
};

export function StatusDot({ status }: { status: LiveStatus }) {
  return (
    <span className={`status status-${status}`} title={HINTS[status]} data-testid="status" data-status={status}>
      <span className="dot" aria-hidden />
      {LABELS[status]}
    </span>
  );
}
