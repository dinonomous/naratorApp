import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

// Cached remote images are served from the local media server. If the upstream
// host rate-limited the first fetch (429), retry a few times with backoff while
// showing a loader, then fall back to the placeholder instead of a broken image.
const RETRY_DELAYS_MS = [1000, 3000, 6000]

export function RemoteImage({
  src,
  alt = '',
  className,
  fallback,
  loading = 'lazy',
}: {
  src: string
  alt?: string
  /** Sizes the frame; the image fills it with object-cover. */
  className?: string
  fallback?: React.ReactNode
  loading?: 'eager' | 'lazy'
}) {
  const frame = useRef<HTMLSpanElement>(null)
  const [inView, setInView] = useState(loading === 'eager')
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<'loading' | 'loaded' | 'retrying' | 'failed'>('loading')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Lazy images only start loading when they come near the viewport (250px margin).
  useEffect(() => {
    if (loading === 'eager') {
      setInView(true)
      return
    }
    if (inView) return
    const el = frame.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true)
          observer.disconnect()
        }
      },
      { rootMargin: '250px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [loading, inView])

  useEffect(() => {
    setAttempt(0)
    setStatus('loading')
    return () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    }
  }, [src])

  const handleError = () => {
    if (attempt >= RETRY_DELAYS_MS.length) {
      setStatus('failed')
      return
    }
    setStatus('retrying')
    timer.current = setTimeout(() => {
      timer.current = null
      setAttempt((a) => a + 1)
      setStatus('loading')
    }, RETRY_DELAYS_MS[attempt])
  }

  const busy = inView && (status === 'loading' || status === 'retrying')

  return (
    <span ref={frame} className={cn('relative block overflow-hidden', className)}>
      {!inView ? (
        <span className="block size-full bg-fill" aria-hidden="true" />
      ) : status === 'failed' ? (
        (fallback ?? <span className="screentone block size-full" />)
      ) : (
        <img
          key={attempt}
          src={src}
          alt={alt}
          loading={loading}
          decoding="async"
          className={cn('size-full object-cover transition-opacity duration-200', status === 'loaded' ? 'opacity-100' : 'opacity-0')}
          onLoad={() => setStatus('loaded')}
          onError={handleError}
        />
      )}
      {busy && (
        <span className="absolute inset-0 grid place-items-center bg-fill/60" aria-hidden="true">
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        </span>
      )}
    </span>
  )
}
