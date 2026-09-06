import { useState } from 'react'
import { ImageIcon, Loader2, Plus, Users } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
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

  return (
    <div className="space-y-6">
      <Section
        title={`Cast (${characters.length})`}
        actions={
          characters.length > 0 && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" size="sm" disabled={clearing}>
                  {clearing && <Loader2 className="mr-2 size-4 animate-spin" />}
                  Clear all
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Delete all character face references for this series?
                  </AlertDialogTitle>
                  <AlertDialogDescription>This can&apos;t be undone.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={clearAll}>Clear all</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )
        }
      >
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : characters.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No characters yet"
            description="Naming the cast lets vision attribute panels to the right person instead of “a man in a coat”. Add them below, or capture a face from a panel in the chapter workspace."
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

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Add character</CardTitle>
          <CardDescription>
            A reference image is optional but makes vision far more reliable at telling similar
            characters apart.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-char-name">Name</Label>
              <Input
                id="new-char-name"
                placeholder="Kaito"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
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
            <Button variant="outline" size="sm" onClick={pickReferenceImage} type="button">
              <ImageIcon className="mr-1 size-4" />
              {imagePath ? 'Reference selected' : 'Pick reference image'}
            </Button>
            {imagePath && (
              <Button variant="ghost" size="sm" onClick={() => setImagePath(null)} type="button">
                Clear
              </Button>
            )}
            <Button
              size="sm"
              className="ml-auto"
              onClick={addCharacter}
              disabled={adding || !name.trim()}
            >
              {adding ? (
                <Loader2 className="mr-1 size-4 animate-spin" />
              ) : (
                <Plus className="mr-1 size-4" />
              )}
              Add character
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
