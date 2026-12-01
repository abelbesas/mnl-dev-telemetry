/** Route fallback: streams instantly so the shell responds while queries run. */
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading">
      <div className="page-header">
        <div className="skeleton" style={{ height: 18, width: 140 }} />
      </div>
      <div className="page-body stack">
        <div className="skeleton" style={{ height: 76 }} />
        <div className="skeleton" style={{ height: 320 }} />
      </div>
    </div>
  );
}
