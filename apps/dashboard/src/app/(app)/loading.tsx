/**
 * Route-level fallback: streams instantly on navigation so the shell responds
 * while the page's queries run, instead of the old page freezing in place.
 */
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading">
      <div className="skeleton sk-title" />
      <div className="skeleton sk-sub" />
      <div className="grid cols-3" style={{ margin: "1.5rem 0" }}>
        <div className="skeleton sk-card" />
        <div className="skeleton sk-card" />
        <div className="skeleton sk-card" />
      </div>
      <div className="skeleton sk-row" />
      <div className="skeleton sk-row" />
      <div className="skeleton sk-row" />
      <div className="skeleton sk-row" />
    </div>
  );
}
