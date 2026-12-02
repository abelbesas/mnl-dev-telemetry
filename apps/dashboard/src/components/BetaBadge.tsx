/** Small "Beta" pill for features still taking feedback (sidebar entry, page title). */
export function BetaBadge({ className = "" }: { className?: string }) {
  return (
    <span
      className={`beta-badge ${className}`.trim()}
      title="Beta — still being refined. Feedback welcome."
    >
      Beta
    </span>
  );
}
