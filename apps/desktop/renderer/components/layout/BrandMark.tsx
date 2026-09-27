/**
 * The app's seal: a vermilion chop with the initial carved out, the way an ink
 * painting is signed. Colours come from the theme tokens, so it follows light
 * and dark without a second asset.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="6" style={{ fill: 'var(--brand)' }} />
      <rect
        x="4.5"
        y="4.5"
        width="23"
        height="23"
        rx="3"
        fill="none"
        strokeWidth="1"
        style={{ stroke: 'var(--brand-foreground)', strokeOpacity: 0.55 }}
      />
      <text
        x="16"
        y="22.4"
        textAnchor="middle"
        fontSize="18"
        fontWeight="600"
        style={{ fontFamily: 'var(--font-serif)', fill: 'var(--brand-foreground)' }}
      >
        N
      </text>
    </svg>
  )
}
