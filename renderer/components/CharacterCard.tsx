import { useState } from 'react'
import { AlertTriangle, Check, GitMerge, Pencil, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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
import type { RouterOutputs } from '@/lib/trpcTypes'

type Character = RouterOutputs['characters']['list'][number]

export function CharacterCard({
  character,
  others,
  seriesSlug,
  onUpdated,
  onDeleted,
  onChanged,
}: {
  character: Character
  /** Every other member, for the merge target picker. */
  others: Character[]
  seriesSlug: string
  onUpdated: (character: Character) => void
  onDeleted: (id: number) => void
  onChanged: () => void | Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(character.name)
  const [description, setDescription] = useState(character.description)
  const [aliasText, setAliasText] = useState(character.aliases.join(', '))
  const [saving, setSaving] = useState(false)
  const [mergeTarget, setMergeTarget] = useState<string>('')
  const [merging, setMerging] = useState(false)

  // Folding A into B deletes A, so the control names the survivor explicitly
  // rather than relying on which card the button sits on.
  const merge = async () => {
    if (!mergeTarget) return
    setMerging(true)
    try {
      const res = await getTrpc().characters.merge.mutate({
        seriesSlug,
        winnerId: Number(mergeTarget),
        loserId: character.id,
      })
      await onChanged()
      toast.success(`Merged into ${res.winner}`, {
        description: `${res.facesRelabelled} faces relabelled, ${res.refsMoved} references moved. "${res.loser}" kept as an alias.`,
      })
    } catch (err) {
      toast.error('Failed to merge', { description: String(err) })
    } finally {
      setMerging(false)
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      const updated = await getTrpc().characters.update.mutate({
        id: character.id,
        name,
        description,
        aliases: aliasText
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean),
      })
      onUpdated(updated)
      setEditing(false)
      toast.success(`Saved ${updated.name}`)
    } catch (err) {
      toast.error('Failed to save character', { description: String(err) })
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    try {
      await getTrpc().characters.remove.mutate(character.id)
      onDeleted(character.id)
      toast.success(`Deleted ${character.name}`)
    } catch (err) {
      toast.error('Failed to delete character', { description: String(err) })
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex items-center gap-3">
        {character.referenceUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={character.referenceUrl}
            alt={character.name}
            className="size-12 rounded-full object-cover"
          />
        ) : (
          <div className="flex size-12 items-center justify-center rounded-full bg-muted text-lg font-semibold text-muted-foreground">
            {character.name.charAt(0).toUpperCase()}
          </div>
        )}
        <div className="min-w-0 flex-1">
          {editing ? (
            <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8" />
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <p className="truncate font-medium">{character.name}</p>
              {character.looksLikeDescriptor && (
                <Badge variant="warning" className="shrink-0 gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  Not a name
                </Badge>
              )}
            </div>
          )}
          {!editing && character.aliases.length > 0 && (
            <p className="truncate text-xs text-muted-foreground">
              also called {character.aliases.join(', ')}
            </p>
          )}
        </div>
        {!editing && (
          <div className="flex gap-1">
            <Button size="icon" variant="ghost" onClick={() => setEditing(true)}>
              <Pencil />
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button size="icon" variant="ghost">
                  <Trash2 />
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete {character.name}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes the character and its reference image. This can&apos;t be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={remove}>Delete</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        )}
      </div>

      {editing ? (
        <div className="flex flex-col gap-2">
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Description"
            rows={2}
          />
          <Input
            value={aliasText}
            onChange={(e) => setAliasText(e.target.value)}
            placeholder="Other names, comma separated (e.g. Mickey, Michael)"
            className="h-8 text-sm"
          />
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setName(character.name)
                setDescription(character.description)
                setAliasText(character.aliases.join(', '))
                setEditing(false)
              }}
            >
              <X /> Cancel
            </Button>
            <Button size="sm" onClick={save} disabled={saving}>
              <Check /> Save
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {character.description || 'No description yet.'}
          </p>

          {/* The facts that decide whether an entry is real: a member with no
              references and no gallery vector is doing nothing but competing for
              matches. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span title="Reference images enrolled for this character">
              <span className="font-medium text-foreground">{character.refCount}</span> refs
            </span>
            {character.inGallery ? (
              <Badge variant="success" className="h-5">In gallery</Badge>
            ) : (
              <Badge variant="secondary" className="h-5" title="No usable face vector — cannot be matched against">
                Not matchable
              </Badge>
            )}
            {character.firstSeenChapter > 0 && <span>first seen ch{character.firstSeenChapter}</span>}
          </div>

          {others.length > 0 && (
            <div className="flex items-center gap-2 border-t pt-3">
              <GitMerge className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <Select value={mergeTarget} onValueChange={setMergeTarget}>
                <SelectTrigger className="h-8 flex-1 text-xs">
                  <SelectValue placeholder="Merge this into…" />
                </SelectTrigger>
                <SelectContent>
                  {others.map((o) => (
                    <SelectItem key={o.id} value={String(o.id)}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button size="sm" variant="outline" disabled={!mergeTarget || merging}>
                    Merge
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      Merge {character.name} into {others.find((o) => String(o.id) === mergeTarget)?.name}?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {character.name} is deleted. Its {character.refCount} reference image(s) move
                      across, every face labelled with its name is relabelled, and
                      &ldquo;{character.name}&rdquo; is kept as an alias so the story can still use
                      that name. Use this when the same person was enrolled twice.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={merge}>Merge</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          )}
        </>
      )}
    </div>
  )
}
