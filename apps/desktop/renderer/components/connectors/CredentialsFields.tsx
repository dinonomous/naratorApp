import { useState } from 'react'
import { Input } from '@/components/ui/input'
import type { RouterOutputs } from '@/lib/trpcTypes'
// Validation + spec are shared with main (same function the router uses when saving).
import { credentialFieldProblem, type ConnectorSpec } from '~/features/connectors/types'

export type FieldStatus = RouterOutputs['connectors']['list']['apps'][string]['fields'][number]

/** Problems with the fields the user is editing; an untouched saved field counts as fine. */
export function credentialProblems(spec: ConnectorSpec, values: Record<string, string>, statuses: FieldStatus[]): string[] {
  const problems: string[] = []
  for (const field of spec.appCredentialFields) {
    const value = (values[field.key] ?? '').trim()
    const saved = statuses.find((s) => s.key === field.key)?.set
    if (!value && saved) continue
    const problem = credentialFieldProblem(field, value)
    if (problem) problems.push(problem)
  }
  return problems
}

export function hasCredentialDraft(spec: ConnectorSpec, values: Record<string, string>): boolean {
  return spec.appCredentialFields.some((f) => (values[f.key] ?? '').trim().length > 0)
}

/**
 * The credential text fields, shared by the setup walkthrough and the quick
 * edit dialog. Validation runs on blur and on submit (not while typing).
 */
export function CredentialFields({
  spec,
  statuses,
  values,
  onChange,
  showErrors,
}: {
  spec: ConnectorSpec
  statuses: FieldStatus[]
  values: Record<string, string>
  onChange: (values: Record<string, string>) => void
  showErrors: boolean
}) {
  const [touched, setTouched] = useState<Record<string, boolean>>({})

  return (
    <div className="space-y-3">
      {spec.appCredentialFields.map((field) => {
        const status = statuses.find((s) => s.key === field.key)
        const value = values[field.key] ?? ''
        const trimmed = value.trim()
        const problem = trimmed || !status?.set ? credentialFieldProblem(field, trimmed) : null
        const visibleProblem = problem && (showErrors || touched[field.key])
        return (
          <div key={field.key}>
            <label className="mb-1 block text-xs font-medium text-primary" htmlFor={`${spec.id}-${field.key}`}>
              {field.label}
              {field.required ? '' : ' (optional)'}
              {status?.set && (
                <span className="ml-2 font-normal text-muted-foreground">saved {status.last4 ? `••••${status.last4}` : ''}</span>
              )}
            </label>
            <Input
              id={`${spec.id}-${field.key}`}
              type={field.secret ? 'password' : 'text'}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(visibleProblem)}
              placeholder={
                status?.set ? `Saved${status.last4 ? ` (••••${status.last4})` : ''} — type to replace` : (field.hint ?? field.label)
              }
              value={value}
              onChange={(e) => onChange({ ...values, [field.key]: e.target.value })}
              onBlur={() => setTouched((t) => ({ ...t, [field.key]: true }))}
              className="h-8 font-mono text-xs"
            />
            {visibleProblem ? (
              <p className="mt-1 text-[11px] text-destructive" role="alert">
                {visibleProblem}
              </p>
            ) : field.hint && !status?.set ? (
              <p className="mt-1 text-[11px] text-muted-foreground">{field.hint}</p>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
