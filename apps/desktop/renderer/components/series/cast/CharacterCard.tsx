import { useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronUp, GitMerge, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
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
type CharacterRef = RouterOutputs['characters']['listReferences'][number]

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
  const [refsOpen, setRefsOpen] = useState(false)
  const [refs, setRefs] = useState<CharacterRef[] | null>(null)
  const [refsLoading, setRefsLoading] = useState(false)
  const [addingRef, setAddingRef] = useState(false)
  const [removingRefId, setRemovingRefId] = useState<number | null>(null)

  const loadRefs = async () => {
    setRefsLoading(true)
    try {
      setRefs(await getTrpc().characters.listReferences.query(character.id))
    } catch (err) {
      reportError('Failed to load references', err)
    } finally {
      setRefsLoading(false)
    }
  }

  const toggleRefs = () => {
    const next = !refsOpen
    setRefsOpen(next)
    if (next && refs === null) void loadRefs()
  }

  const addReference = async () => {
    const path = await getTrpc().files.pickPath.mutate()
    if (!path) return
    setAddingRef(true)
    try {
      await getTrpc().characters.addReference.mutate({ characterId: character.id, sourcePath: path })
      await loadRefs()
      await onChanged()
      toast.success('Reference added')
    } catch (err) {
      reportError('Failed to add reference', err)
    } finally {
      setAddingRef(false)
    }
  }

  const removeReference = async (refId: number) => {
    setRemovingRefId(refId)
    try {
      await getTrpc().characters.removeReference.mutate(refId)
      setRefs((prev) => prev?.filter((r) => r.id !== refId) ?? null)
      await onChanged()
      toast.success('Reference removed')
    } catch (err) {
      reportError('Failed to remove reference', err)
    } finally {
      setRemovingRefId(null)
    }
  }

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
      reportError('Failed to merge', err)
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
      reportError('Failed to save character', err)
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
      reportError('Failed to delete character', err)
    }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border bg-card p-3">
      <div className="flex items-center gap-3">
        {character.referenceUrl ? (
          <img
            loading="lazy"
            src={character.referenceUrl}
            alt={character.name}
            className="size-11 rounded-lg border object-cover object-top"
          />
        ) : (
          <div className="screentone flex size-11 items-center justify-center rounded-lg border font-serif text-[18px] text-muted-foreground">
            {character.name.charAt(0).toUpperCase()}
          </div>
        )}
        <div className="min-w-0 flex-1">
          {editing ? (
            <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8" />
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <p className="title-serif truncate text-[15px] capitalize">{character.name}</p>
              {character.looksLikeDescriptor && (
                <Badge variant="warning" className="shrink-0 gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  Not a name
                </Badge>
              )}
            </div>
          )}
          {!editing && character.aliases.length > 0 && (
            <p className="truncate text-xs text-muted-foreground">also called {character.aliases.join(', ')}</p>
          )}
        </div>
        {!editing && (
          <div className="flex gap-0.5">
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-muted-foreground"
              onClick={() => setEditing(true)}
              aria-label={`Edit ${character.name}`}
            >
              <Pencil className="size-3.5" />
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${character.name}`}
                >
                  <Trash2 className="size-3.5" />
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
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description" rows={2} />
          <Input
            value={aliasText}
            onChange={(e) => setAliasText(e.target.value)}
            placeholder="Other names, comma separated (e.g. Mickey, Michael)"
            className="h-8 text-sm"
          />
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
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
          {others.length > 0 && (
            <div className="flex items-center gap-2 border-t pt-2.5">
              <GitMerge className="size-3.5 shrink-0 text-muted-foreground" />
              <Select value={mergeTarget} onValueChange={setMergeTarget}>
                <SelectTrigger size="sm" className="flex-1">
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
                  <Button size="sm" variant="secondary" disabled={!mergeTarget || merging}>
                    Merge
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      Merge {character.name} into {others.find((o) => String(o.id) === mergeTarget)?.name}?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {character.name} is deleted. Its {character.refCount} reference image(s) move across, every face labelled with its
                      name is relabelled, and &ldquo;{character.name}&rdquo; is kept as an alias so the story can still use that name. Use
                      this when the same person was enrolled twice.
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
        </div>
      ) : (
        <>
          <p className="line-clamp-3 text-[12px] leading-relaxed text-muted-foreground">{character.description || 'No description yet.'}</p>

          {/* The facts that decide whether an entry is real: a member with no
              references and no gallery vector is doing nothing but competing for
              matches. */}
          <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
            <button
              type="button"
              onClick={toggleRefs}
              className="flex items-center gap-0.5 hover:text-foreground"
              title="Reference images enrolled for this character"
            >
              <span className="font-medium text-foreground">{character.refCount}</span> refs
              {refsOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            </button>
            {character.inGallery ? (
              <Badge variant="success">Matchable</Badge>
            ) : (
              <Badge variant="secondary" title="No usable face vector — cannot be matched against">
                Not matchable
              </Badge>
            )}
            {character.firstSeenChapter > 0 && <span>First seen in chapter {character.firstSeenChapter}</span>}
          </div>

          {refsOpen && (
            <div className="flex flex-wrap gap-2 border-t pt-2.5">
              {refsLoading ? (
                <Loader2 className="size-4 animate-spin text-muted-foreground" />
              ) : (
                refs?.map((ref) => (
                  <div key={ref.id} className="group relative size-14 shrink-0">
                    {ref.url ? (
                      <img
                        loading="lazy"
                        src={ref.url}
                        alt={ref.label || character.name}
                        className="size-14 rounded-md border object-cover"
                      />
                    ) : (
                      <div className="screentone size-14 rounded-md border" />
                    )}
                    <button
                      type="button"
                      onClick={() => removeReference(ref.id)}
                      disabled={removingRefId === ref.id}
                      aria-label="Remove reference"
                      className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-destructive text-destructive-foreground opacity-0 transition-opacity group-hover:opacity-100"
                    >
                      {removingRefId === ref.id ? <Loader2 className="size-2.5 animate-spin" /> : <X className="size-2.5" />}
                    </button>
                  </div>
                ))
              )}
              <button
                type="button"
                onClick={addReference}
                disabled={addingRef}
                aria-label="Add reference image"
                className="flex size-14 shrink-0 items-center justify-center rounded-md border border-dashed text-muted-foreground hover:text-foreground"
              >
                {addingRef ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
