import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { getTrpc } from '@/lib/trpc'

/**
 * Series-level narration memory (`series.story.*`). Owns its own load/save
 * cycle — nothing else on the page reads it.
 */
export function StoryMemoryCard({ slug }: { slug: string }) {
  const [totalSummary, setTotalSummary] = useState('')
  const [openHooksText, setOpenHooksText] = useState('')
  const [recentChunksCount, setRecentChunksCount] = useState(0)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const story = await getTrpc().series.story.get.query(slug)
    setTotalSummary(story.totalSummary)
    setOpenHooksText(story.openHooks.join('\n'))
    setRecentChunksCount(story.recentChunks.length)
  }, [slug])

  useEffect(() => {
    load().catch((err) => toast.error('Failed to load story memory', { description: String(err) }))
  }, [load])

  const openHooks = () =>
    openHooksText
      .split('\n')
      .map((h) => h.trim())
      .filter(Boolean)

  const save = async () => {
    setSaving(true)
    try {
      await getTrpc().series.story.put.mutate({
        slug,
        totalSummary,
        openHooks: openHooks(),
        recentChunks: [],
      })
      await load()
      toast.success('Story memory saved')
    } catch (err) {
      toast.error('Failed to save story memory', { description: String(err) })
    } finally {
      setSaving(false)
    }
  }

  // Saving with an empty `recentChunks` is what drops the tail — the summary
  // and hooks are written back unchanged.
  const clearNarrationTail = async () => {
    try {
      await getTrpc().series.story.put.mutate({
        slug,
        totalSummary,
        openHooks: openHooks(),
        recentChunks: [],
      })
      await load()
      toast.success('Narration continuity tail cleared')
    } catch (err) {
      toast.error('Failed to clear narration tail', { description: String(err) })
    }
  }

  const clearAll = async () => {
    try {
      await getTrpc().series.story.clear.mutate(slug)
      await load()
      toast.success('Story memory cleared')
    } catch (err) {
      toast.error('Failed to clear story memory', { description: String(err) })
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Story so far</CardTitle>
        <CardDescription>
          What the narrator remembers across chapters. Edit or clear it before a fresh run — stale memory is the usual cause of narration
          referring to events that never happened.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="m-summary">Summary</Label>
          <textarea
            id="m-summary"
            value={totalSummary}
            onChange={(e) => setTotalSummary(e.target.value)}
            rows={6}
            placeholder="The story so far, compressed across chapters"
            className="caption-box field-sizing-content resize-none"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="m-hooks">Open hooks</Label>
          <textarea
            id="m-hooks"
            value={openHooksText}
            onChange={(e) => setOpenHooksText(e.target.value)}
            rows={4}
            placeholder="Unresolved threads, one per line"
            className="caption-box field-sizing-content max-h-80 resize-none"
          />
          <p className="text-[12px] text-muted-foreground">
            One thread per line · {openHooks().length} open · continuity tail holds {recentChunksCount} chunk
            {recentChunksCount === 1 ? '' : 's'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save story memory
          </Button>
          {recentChunksCount > 0 && (
            <Button variant="secondary" onClick={clearNarrationTail}>
              Clear continuity tail
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" className="ml-auto text-muted-foreground hover:text-destructive">
                Clear all memory
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Clear all story memory?</AlertDialogTitle>
                <AlertDialogDescription>
                  This erases the summary, open hooks and continuity tail for this series. This can&apos;t be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={clearAll}>Clear</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </CardContent>
    </Card>
  )
}
