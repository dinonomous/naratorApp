import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Check,
  CircleAlert,
  Droplet,
  Eye,
  EyeOff,
  ImageIcon,
  ImageUp,
  Loader2,
  Maximize2,
  Move,
  Palette,
  Scan,
  Stamp,
  Type,
  Undo2,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { LoadingState } from '@/components/ui/empty-state'
import { Segmented } from '@/components/ui/segmented'
import { Field, Range } from '@/components/voice/VoiceProfileEditor'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import { cn } from '@/lib/utils'
import type { RouterOutputs } from '@/lib/trpcTypes'
import {
  DEFAULT_SIZE,
  DEFAULT_WATERMARK,
  MARGIN_RANGE,
  OPACITY_RANGE,
  POSITION_WARNINGS,
  SIZE_RANGE,
  TEXT_PAD,
  TEXT_RENDER_PX,
  TEXT_MAX,
  WATERMARK_POSITIONS,
  markBox,
  watermarkProblem,
  type WatermarkPosition,
  type WatermarkSettings,
} from '~/features/video/watermark'
import { OUT_H, OUT_W } from '~/features/video/kenBurnsGeometry'

const STATES = [
  { id: 'off', label: 'Off', icon: EyeOff },
  { id: 'on', label: 'On', icon: Eye },
] as const
const KINDS = [
  { id: 'image', label: 'Logo', icon: ImageIcon },
  { id: 'text', label: 'Text', icon: Type },
] as const

const pct = (v: number) => `${Math.round(v)}%`
const POSITION_LABEL = (p: WatermarkPosition) => (p === 'center' ? 'centre' : p.replace('-', ' ').replace('center', 'centre'))

/**
 * The app-wide video watermark (plan 21). One setting for every series; burned into each panel clip at render, so
 * recaps and range videos carry it too. The preview places the mark with the export's own `markBox`.
 */
export function WatermarkCard() {
  const { data, loading, refetch } = useQuery<RouterOutputs['video']['watermark']['get'] | null>(
    () => getTrpc().video.watermark.get.query(),
    [],
    null,
  )
  const { data: panelUrl } = useQuery<string | null>(() => getTrpc().video.watermark.previewPanel.query(), [], null)
  const [draft, setDraft] = useState<WatermarkSettings>(DEFAULT_WATERMARK)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState<'save' | 'pick' | null>(null)

  useEffect(() => {
    if (!data) return
    setDraft(data.settings)
    setImageUrl(data.imageUrl)
  }, [data])

  if (loading || !data) return <LoadingState shape="cards" count={1} />

  const saved = data.settings
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const problem = watermarkProblem(draft)
  const set = (patch: Partial<WatermarkSettings>) => setDraft((d) => ({ ...d, ...patch }))

  const pickImage = async () => {
    const filePath = await getTrpc().files.pickPath.mutate()
    if (!filePath) return
    setBusy('pick')
    try {
      const picked = await getTrpc().video.watermark.importImage.mutate(filePath)
      set({ imageAssetId: picked.assetId, kind: 'image', enabled: true })
      setImageUrl(picked.url)
    } catch (err) {
      reportError('Could not use that image', err)
    } finally {
      setBusy(null)
    }
  }

  const save = async () => {
    setBusy('save')
    try {
      await getTrpc().video.watermark.set.mutate(draft)
      await refetch()
      toast.success(draft.enabled ? 'Watermark saved' : 'Watermark turned off', {
        description: 'Applies to videos rendered from now on. Re-render a chapter’s video to update it.',
      })
    } catch (err) {
      reportError('Saving the watermark', err)
    } finally {
      setBusy(null)
    }
  }

  const summary = !saved.enabled
    ? 'Off — videos render without a mark'
    : `${saved.kind === 'image' ? 'Logo' : `“${saved.text}”`} · ${POSITION_LABEL(saved.position)} · ${pct(saved.opacity * 100)} opacity`

  return (
    <Card>
      <CardContent className="space-y-5">
        <div className="flex items-center gap-3">
          <span className="tile-video grid size-9 shrink-0 place-items-center rounded-lg" aria-hidden="true">
            <Stamp className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-medium text-primary">Video watermark</p>
            <p className="truncate text-[12px] text-muted-foreground">{summary}</p>
          </div>
          <Segmented
            label="Watermark"
            value={draft.enabled ? 'on' : 'off'}
            options={STATES}
            onChange={(v) => set({ enabled: v === 'on' })}
            disabled={busy !== null}
          />
        </div>

        <div className={cn('grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]', !draft.enabled && 'opacity-60')}>
          <div className="space-y-3">
            <Field icon={Stamp} label="Mark">
              <Segmented
                label="Watermark kind"
                value={draft.kind}
                options={KINDS}
                onChange={(kind) => set({ kind, size: draft.kind === kind ? draft.size : DEFAULT_SIZE[kind] })}
                disabled={busy !== null}
              />
            </Field>

            {draft.kind === 'image' ? (
              <Field icon={ImageUp} label="Logo" hint="A PNG with a transparent background looks cleanest.">
                <div className="flex items-center gap-3">
                  <span className="screentone grid size-12 shrink-0 place-items-center overflow-hidden rounded-lg border">
                    {imageUrl && draft.imageAssetId ? (
                      <img src={imageUrl} alt="Watermark logo" className="max-h-full max-w-full object-contain" />
                    ) : (
                      <ImageIcon className="size-4 text-muted-foreground" />
                    )}
                  </span>
                  <Button size="sm" variant="secondary" onClick={pickImage} disabled={busy !== null}>
                    {busy === 'pick' ? <Loader2 className="animate-spin" /> : <ImageUp />}
                    {draft.imageAssetId ? 'Replace' : 'Choose image'}
                  </Button>
                </div>
              </Field>
            ) : (
              <>
                <Field icon={Type} label="Text" hint={`Your channel name or @handle, up to ${TEXT_MAX} characters.`}>
                  <Input
                    value={draft.text}
                    maxLength={TEXT_MAX}
                    placeholder="@yourchannel"
                    onChange={(e) => set({ text: e.target.value })}
                    aria-label="Watermark text"
                  />
                </Field>
                <Field icon={Palette} label="Colour">
                  <label className="flex h-8 w-fit cursor-pointer items-center gap-2 rounded-full bg-fill px-1.5 pr-3 text-[12px] font-mono hover:bg-fill-hover">
                    <span className="size-5 rounded-full border shadow-sm" style={{ background: draft.textColor }} />
                    {draft.textColor}
                    <input
                      type="color"
                      value={draft.textColor}
                      onChange={(e) => set({ textColor: e.target.value })}
                      className="sr-only"
                      aria-label="Watermark text colour"
                    />
                  </label>
                </Field>
              </>
            )}

            <Field
              icon={Move}
              label="Position"
              hint={
                POSITION_WARNINGS[draft.position] ??
                (draft.position === 'top-right' ? 'Recommended: clear of captions, controls and YouTube’s own watermark.' : undefined)
              }
            >
              <PositionGrid value={draft.position} onChange={(position) => set({ position })} />
            </Field>
            <Field icon={Maximize2} label="Size">
              <Range
                label="Size"
                value={draft.size}
                range={SIZE_RANGE}
                step={0.5}
                format={(v) => `${v}%`}
                onChange={(size) => set({ size })}
              />
            </Field>
            <Field icon={Droplet} label="Opacity">
              <Range
                label="Opacity"
                value={draft.opacity}
                range={OPACITY_RANGE}
                step={0.05}
                format={(v) => pct(v * 100)}
                onChange={(opacity) => set({ opacity })}
              />
            </Field>
            <Field icon={Scan} label="Margin" hint="5% is the broadcast safe area.">
              <Range
                label="Margin"
                value={draft.margin}
                range={MARGIN_RANGE}
                step={0.5}
                format={(v) => `${v}%`}
                onChange={(margin) => set({ margin })}
              />
            </Field>
          </div>

          <Preview settings={draft} imageUrl={imageUrl} panelUrl={panelUrl} />
        </div>

        {dirty && (
          <div className="flex items-center gap-2 border-t pt-4 animate-in fade-in">
            {problem ? (
              <span className="mr-auto flex items-center gap-1.5 text-[12px] text-destructive">
                <CircleAlert className="size-3.5" />
                {problem}
              </span>
            ) : (
              <span className="mr-auto text-[12px] text-muted-foreground">Unsaved changes</span>
            )}
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(saved)
                setImageUrl(data.imageUrl)
              }}
              disabled={busy !== null}
            >
              <Undo2 />
              Discard
            </Button>
            <Button onClick={save} disabled={busy !== null || Boolean(problem)}>
              {busy === 'save' ? <Loader2 className="animate-spin" /> : <Check />}
              Save
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

/** Nine anchors in a little 16:9 frame; the mark sits where you click. */
function PositionGrid({ value, onChange }: { value: WatermarkPosition; onChange: (p: WatermarkPosition) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label="Watermark position"
      className="grid aspect-video w-36 grid-cols-3 grid-rows-3 gap-1 rounded-lg bg-fill p-1"
    >
      {WATERMARK_POSITIONS.map((p) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={value === p}
          aria-label={POSITION_LABEL(p)}
          title={POSITION_LABEL(p)}
          onClick={() => onChange(p)}
          className={cn(
            'grid place-items-center rounded-[5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60',
            value === p ? 'bg-primary text-primary-foreground shadow-sm' : 'hover:bg-card',
          )}
        >
          <span
            className={cn(
              'size-1.5 rounded-full',
              value === p ? 'bg-current' : POSITION_WARNINGS[p] ? 'bg-muted-foreground/30' : 'bg-muted-foreground/60',
            )}
          />
        </button>
      ))}
    </div>
  )
}

/**
 * A 1920×1080 stage scaled to fit, drawn like the export: the panel over a blurred, darkened copy of itself
 * (kenBurnsGeometry: 42 px top and bottom), the mark from `markBox`, the 5% safe area dashed.
 */
function Preview({ settings, imageUrl, panelUrl }: { settings: WatermarkSettings; imageUrl: string | null; panelUrl: string | null }) {
  const frame = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const [scale, setScale] = useState(0)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)

  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / OUT_W))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Text has no natural size until it's laid out at the export's render size.
  useLayoutEffect(() => {
    if (settings.kind !== 'text' || !textRef.current) return
    setNatural({ w: textRef.current.offsetWidth, h: textRef.current.offsetHeight })
  }, [settings.kind, settings.text])

  const showImage = settings.kind === 'image' && imageUrl && settings.imageAssetId
  const showText = settings.kind === 'text' && settings.text
  const box = natural && (showImage || showText) ? markBox(settings, natural.w, natural.h) : null

  return (
    <div className="space-y-2">
      <div ref={frame} className="relative aspect-video w-full overflow-hidden rounded-xl bg-black shadow-sm ring-1 ring-border">
        <div className="absolute top-0 left-0 origin-top-left" style={{ width: OUT_W, height: OUT_H, transform: `scale(${scale})` }}>
          {panelUrl ? (
            <>
              <img src={panelUrl} alt="" className="absolute inset-0 size-full scale-110 object-cover blur-[40px] brightness-[0.55]" />
              <img
                src={panelUrl}
                alt="Sample panel"
                className="absolute top-[42px] left-1/2 h-[996px] max-w-[1848px] -translate-x-1/2 object-contain drop-shadow-[0_3px_10px_rgba(0,0,0,0.5)]"
              />
            </>
          ) : (
            <div className="screentone absolute inset-0" />
          )}

          <div
            className="pointer-events-none absolute border-2 border-dashed border-white/25"
            style={{ inset: `${OUT_H * 0.05}px ${OUT_W * 0.05}px` }}
            aria-hidden="true"
          />

          {showImage && (
            <img
              src={imageUrl}
              alt=""
              onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              className="absolute"
              style={
                box
                  ? { left: box.x, top: box.y, width: box.w, height: box.h, opacity: settings.enabled ? settings.opacity : 0.25 }
                  : { visibility: 'hidden' }
              }
            />
          )}

          {showText && (
            <span
              ref={textRef}
              className="absolute top-0 left-0 origin-top-left font-sans leading-[1.2] font-bold whitespace-pre"
              style={{
                fontSize: TEXT_RENDER_PX,
                padding: TEXT_PAD,
                color: settings.textColor,
                textShadow: '4px 4px 6px rgba(0,0,0,0.7)',
                ...(box
                  ? {
                      transform: `translate(${box.x}px, ${box.y}px) scale(${box.h / (natural?.h || 1)})`,
                      opacity: settings.enabled ? settings.opacity : 0.25,
                    }
                  : { visibility: 'hidden' }),
              }}
            >
              {settings.text}
            </span>
          )}
        </div>
      </div>
      <p className="text-[12px] text-muted-foreground">
        {panelUrl ? 'Your latest narrated panel, framed as the video frames it.' : 'Narrate a chapter to preview on a real panel.'} Dashed:
        the 5% broadcast safe area.
      </p>
    </div>
  )
}
