import { useCallback, useEffect, useState } from 'react'
import Head from 'next/head'
import { useRouter } from 'next/router'
import { Loader2, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { PageBody, PageHeader, Section } from '@/components/layout/Page'

type ScraperSource = RouterOutputs['scrapers']['listSources'][number]
type SearchResult = RouterOutputs['scrapers']['search'][number]

export default function BrowsePage() {
  const router = useRouter()

  const [sources, setSources] = useState<ScraperSource[]>([])
  const [sourceId, setSourceId] = useState('webtoons')
  const [sourcesLoading, setSourcesLoading] = useState(true)

  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [showingPopular, setShowingPopular] = useState(true)

  useEffect(() => {
    const loadSources = async () => {
      setSourcesLoading(true)
      try {
        const list = await getTrpc().scrapers.listSources.query()
        setSources(list)
        if (list.length > 0) setSourceId(list[0].id)
      } catch (err) {
        toast.error('Failed to load sources', { description: String(err) })
      } finally {
        setSourcesLoading(false)
      }
    }
    loadSources()
  }, [])

  const loadPopular = useCallback(async (id: string) => {
    setLoading(true)
    try {
      setResults(await getTrpc().scrapers.browse.query({ sourceId: id }))
      setShowingPopular(true)
    } catch (err) {
      toast.error('Failed to load browse results', { description: String(err) })
    } finally {
      setLoading(false)
    }
  }, [])

  // Switching source always resets to that source's popular listing — carrying
  // the previous source's result set over would show rows you can't open.
  useEffect(() => {
    setQuery('')
    loadPopular(sourceId)
  }, [sourceId, loadPopular])

  const search = async () => {
    if (!query.trim()) {
      await loadPopular(sourceId)
      return
    }
    setLoading(true)
    try {
      const found = await getTrpc().scrapers.search.query({ sourceId, query })
      setResults(found)
      setShowingPopular(false)
      if (found.length === 0) toast.info('No results found')
    } catch (err) {
      toast.error('Search failed', { description: String(err) })
    } finally {
      setLoading(false)
    }
  }

  const sourceName = sources.find((s) => s.id === sourceId)?.name || sourceId

  return (
    <>
      <Head>
        <title>Browse — naratorApp</title>
      </Head>

      <PageHeader
        title="Browse"
        description="Find a series on a source, then import the chapters you want."
        actions={
          <div className="w-48">
            <Select value={sourceId} onValueChange={setSourceId} disabled={sourcesLoading}>
              <SelectTrigger aria-label="Source">
                <SelectValue placeholder="Source…" />
              </SelectTrigger>
              <SelectContent>
                {sources.map((source) => (
                  <SelectItem key={source.id} value={source.id}>
                    {source.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      />

      <PageBody width="wide">
        <div className="space-y-6">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') search()
                }}
                placeholder={`Search ${sourceName}…`}
                aria-label={`Search ${sourceName}`}
                className="pl-9"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('')
                    loadPopular(sourceId)
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
            <Button onClick={search} disabled={loading}>
              {loading && <Loader2 className="mr-1 size-4 animate-spin" />}
              Search
            </Button>
          </div>

          <Section
            title={showingPopular ? `Popular on ${sourceName}` : `Results for “${query}”`}
          >
            {loading ? (
              <div className="flex justify-center py-12">
                <Loader2 className="size-5 animate-spin text-muted-foreground" />
              </div>
            ) : results.length === 0 ? (
              <EmptyState
                icon={Search}
                title="No results"
                description={`Nothing came back from ${sourceName}. Try a different term or source.`}
              />
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                {results.map((result) => (
                  <button
                    key={result.externalId}
                    type="button"
                    onClick={() =>
                      router.push(
                        `/browse/series?sourceId=${encodeURIComponent(sourceId)}&externalId=${encodeURIComponent(result.externalId)}`,
                      )
                    }
                    className="group flex flex-col overflow-hidden rounded-lg border bg-card text-left outline-none hover:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {result.coverUrl ? (
                      <img
                        src={result.coverUrl}
                        alt=""
                        className="aspect-[3/4] w-full object-cover"
                      />
                    ) : (
                      <div className="flex aspect-[3/4] w-full items-center justify-center bg-muted text-xs text-muted-foreground">
                        No cover
                      </div>
                    )}
                    <div className="p-2.5">
                      <p className="line-clamp-2 text-sm font-medium">{result.title}</p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </Section>
        </div>
      </PageBody>
    </>
  )
}
