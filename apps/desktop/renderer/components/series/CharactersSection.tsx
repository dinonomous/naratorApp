import { useState } from 'react'
import { ImageIcon, Loader2, Plus, Users } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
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
import { CharacterCard } from '@/components/CharacterCard'
import { Section } from '@/components/layout/Page'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Character = RouterOutputs['characters']['list'][number]

/**
 * The series' cast. Self-contained: the add form, the clear-all confirmation,
 * and the per-card edits all mutate through tRPC and then ask the owning page
 * to refetch via `onChanged`.
 */
export function CharactersSection({
  seriesSlug,
  characters,
  loading,
  onChanged,
}: {
  seriesSlug: string
  characters: Character[]
  loading: boolean
  onChanged: () => void | Promise<void>
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [imagePath, setImagePath] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [clearing, setClearing] = useState(false)

  const pickReferenceImage = async () => {
    const path = await getTrpc().files.pickPath.mutate()
    if (path) setImagePath(path)
  }

  const addCharacter = async () => {
    if (!name.trim()) return
    setAdding(true)
    try {
      await getTrpc().characters.create.mutate({
        seriesSlug,
        name: name.trim(),
        description: description.trim(),
        referenceImagePath: imagePath ?? undefined,
      })
      await onChanged()
      const added = name.trim()
      setName('')
      setDescription('')
      setImagePath(null)
      toast.success(`Added ${added}`)
    } catch (err) {
      toast.error('Failed to add character', { description: String(err) })
    } finally {
      setAdding(false)
    }
  }

  const clearAll = async () => {
    setClearing(true)
    try {
      await getTrpc().characters.removeAll.mutate(seriesSlug)
      await onChanged()
      toast.success('All characters cleared')
    } catch (err) {
      toast.error('Failed to clear characters', { description: String(err) })
    } finally {
      setClearing(false)
    }
  }

  const [formOpen, setFormOpen] = useState(false)

  return (
    <Section
      title={`Cast · ${characters.length}`}
      actions={
        <>
          {characters.length > 0 && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" disabled={clearing}>
                  {clearing && <Loader2 className="animate-spin" />}
                  Clear all
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete the whole cast?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Every character and their reference faces for this series are removed. This can&apos;t be
                    undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={clearAll}>Clear all</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          <Button size="sm" variant={formOpen ? 'secondary' : 'default'} onClick={() => setFormOpen((v) => !v)}>
            <Plus />
            Add character
          </Button>
        </>
      }
    >
      {formOpen && (
        <Card>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
              <div className="space-y-1.5">
                <Label htmlFor="new-char-name">Name</Label>
                <Input id="new-char-name" placeholder="Kaito" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-char-desc">Description</Label>
                <Input
                  id="new-char-desc"
                  placeholder="Silver hair, red coat, scar over left eye"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={pickReferenceImage} type="button">
                <ImageIcon />
                {imagePath ? 'Reference picked' : 'Pick a reference image'}
              </Button>
              {imagePath && (
                <Button variant="ghost" size="sm" onClick={() => setImagePath(null)} type="button">
                  Clear
                </Button>
              )}
              <span className="text-[12px] text-muted-foreground">
                Optional, but it helps vision tell similar characters apart.
              </span>
              <Button size="sm" className="ml-auto" onClick={addCharacter} disabled={adding || !name.trim()}>
                {adding && <Loader2 className="animate-spin" />}
                Add
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <LoadingState shape="cards" />
      ) : characters.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No characters yet"
          description="Naming the cast lets vision attribute panels to the right person instead of “a man in a coat”. Add one here, or name the faces Cast ID finds on a chapter."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {characters.map((c) => (
            <CharacterCard
              key={c.id}
              character={c}
              others={characters.filter((o) => o.id !== c.id)}
              seriesSlug={seriesSlug}
              onUpdated={onChanged}
              onDeleted={onChanged}
              onChanged={onChanged}
            />
          ))}
        </div>
      )}
    </Section>
  )
}
