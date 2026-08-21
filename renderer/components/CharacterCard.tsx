import { useState } from 'react'
import { Pencil, Trash2, X, Check } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import type { RouterOutputs } from '@/lib/trpcTypes'

type Character = RouterOutputs['characters']['list'][number]

export function CharacterCard({
  character,
  onUpdated,
  onDeleted,
}: {
  character: Character
  onUpdated: (character: Character) => void
  onDeleted: (id: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(character.name)
  const [description, setDescription] = useState(character.description)
  const [saving, setSaving] = useState(false)

  const save = async () => {
    setSaving(true)
    try {
      const updated = await getTrpc().characters.update.mutate({ id: character.id, name, description })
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
            <p className="truncate font-medium">{character.name}</p>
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
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setName(character.name)
                setDescription(character.description)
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
        <p className="text-sm text-muted-foreground">
          {character.description || 'No description yet.'}
        </p>
      )}
    </div>
  )
}
