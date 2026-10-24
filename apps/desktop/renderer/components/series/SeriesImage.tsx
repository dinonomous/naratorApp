/**
 * A series' picture in a 16:9 slot. The generated thumbnail is landscape and
 * fills it; the source cover is portrait, so it is shown whole over a blurred,
 * enlarged copy of itself instead of being cropped to a strip.
 */
export function SeriesImage({
  series,
  fallback,
}: {
  series: { thumbnailUrl: string | null; coverUrl: string | null }
  fallback: React.ReactNode
}) {
  if (series.thumbnailUrl) {
    return <img loading="lazy" src={series.thumbnailUrl} alt="" className="aspect-video w-full border-b object-cover" />
  }
  if (!series.coverUrl) return <>{fallback}</>
  return (
    <div className="relative aspect-video w-full overflow-hidden border-b bg-muted">
      <img
        loading="lazy"
        src={series.coverUrl}
        alt=""
        aria-hidden
        className="absolute inset-0 size-full scale-125 object-cover blur-xl brightness-75"
      />
      <img loading="lazy" src={series.coverUrl} alt="" className="relative size-full object-contain" />
    </div>
  )
}
