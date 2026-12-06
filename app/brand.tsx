export function BrandMark({ size = 20 }: { size?: number }) {
  return <svg className="brand-mark" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="9.5" cy="12" r="6.25" stroke="currentColor" strokeWidth="1.5" opacity="0.55" />
    <circle cx="14.5" cy="12" r="6.25" stroke="currentColor" strokeWidth="1.5" opacity="0.92" />
    <circle cx="12" cy="12" r="1.75" fill="var(--accent)" />
  </svg>;
}
