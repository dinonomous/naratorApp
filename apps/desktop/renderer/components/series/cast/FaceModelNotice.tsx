import Link from 'next/link'
import { AlertTriangle, ScanFace } from 'lucide-react'
import { useFaceModel } from '@/hooks/useFaceModel'

/**
 * After a face-model change: which chapters still hold faces from the old model. Their names stay; matching just
 * leaves those faces out, and re-running a chapter's Cast ID moves it over. Nothing shows while all are current.
 */
export function FaceModelNotice({ seriesSlug }: { seriesSlug: string }) {
  const { status } = useFaceModel(seriesSlug)
  if (!status) return null

  if (status.error) {
    return (
      <p role="status" className="flex items-center gap-2 rounded-lg bg-warning/8 px-3 py-2 text-[12px] text-warning">
        <AlertTriangle className="size-4 shrink-0" />
        <span>
          <b className="font-semibold">Face model isn&apos;t ready.</b> Face matching is paused until it is. {status.error}
        </span>
      </p>
    )
  }

  const old = status.oldChapters
  if (old.length === 0) return null
  const from = [...new Set(old.map((c) => c.modelLabel))].join(', ')
  return (
    <div role="status" className="space-y-2 rounded-lg bg-warning/8 px-3 py-2.5 text-[12px] text-warning">
      <p className="flex items-center gap-2">
        <ScanFace className="size-4 shrink-0" />
        <span>
          <b className="font-semibold">
            {old.length} {old.length === 1 ? 'chapter uses' : 'chapters use'} faces from {from}.
          </b>{' '}
          Their names are kept, but matching leaves those faces out. Re-run Cast ID on a chapter to re-detect it with {status.modelLabel}:
          that chapter's face names and groups are redone, cast references stay.
        </span>
      </p>
      <div className="flex flex-wrap gap-1 pl-6">
        {old.map((c) => (
          <Link
            key={c.chapterId}
            href={`/library/chapter?slug=${encodeURIComponent(seriesSlug)}&chapter=${c.chapterNumber}&stage=castId`}
            title={`${c.faces} faces from ${c.modelLabel}`}
            className="rounded-full bg-card px-2 py-0.5 font-mono text-[11px] text-foreground outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            ch {c.chapterNumber}
          </Link>
        ))}
      </div>
    </div>
  )
}
