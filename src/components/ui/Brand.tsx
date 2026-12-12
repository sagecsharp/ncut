export function Brand() {
  return (
    <span className="ncut-brand" aria-hidden="true">
      <svg width="25" height="25" viewBox="4 4 24 24">
        <rect x="5" y="8" width="14" height="6" rx="1.5" fill="var(--accent)" />
        <rect x="11" y="18" width="16" height="6" rx="1.5" fill="var(--text-faint)" />
        <rect x="20.5" y="5" width="2" height="22" fill="var(--playhead)" />
      </svg>
      ncut
    </span>
  );
}
