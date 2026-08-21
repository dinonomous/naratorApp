import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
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

  const openHooks = () => openHooksText.split('\n').map((h) => h.trim()).filter(Boolean)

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
        <CardTitle className="text-base">Story so far</CardTitle>
        <CardDescription>
          What the narrator remembers across chapters. Edit or clear this before a fresh run —
          stale memory is the usual cause of narration referring to events that never happened.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="m-summary">Total summary</Label>
          <Textarea
            id="m-summary"
            value={totalSummary}
            onChange={(e) => setTotalSummary(e.target.value)}
            rows={5}
            placeholder="Compressed story so far across chapters…"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="m-hooks">Open hooks</Label>
          <Textarea
            id="m-hooks"
            value={openHooksText}
            onChange={(e) => setOpenHooksText(e.target.value)}
            rows={3}
            placeholder="Unresolved plot threads — one per line"
          />
          <p className="text-xs text-muted-foreground">One per line.</p>
        </div>

        <div className="flex items-center justify-between rounded-md border px-3 py-2">
          <span className="text-sm text-muted-foreground">Narration continuity tail</span>
          <span className="text-sm font-medium">
            {recentChunksCount} chunk{recentChunksCount === 1 ? '' : 's'}
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save story memory
          </Button>
          {recentChunksCount > 0 && (
            <Button variant="outline" onClick={clearNarrationTail}>
              Clear narration tail
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" className="text-destructive hover:text-destructive">
                Clear all story memory
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Clear all story memory?</AlertDialogTitle>
                <AlertDialogDescription>
                  This erases the total summary, open hooks, and narration continuity tail for this
                  series. This can&apos;t be undone.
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
