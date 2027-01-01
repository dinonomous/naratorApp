import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { CONNECTOR_SPECS } from '../../main/features/connectors/specs'
import { CONNECTOR_ADAPTERS } from '../../main/features/connectors/adapters'
import {
  buildUpdateResource,
  classifyYouTubeError,
  PublishVideoInput,
  tagsLength,
} from '../../main/features/connectors/platforms/youtube/meta'
import { runCapability, type PublicationPatch, type PublicationRecord, type RunDeps } from '../../main/features/connectors/invoke'
import { TokenManager } from '../../main/features/connectors/tokens'
import { ConnectorError, credentialFieldProblem, type ConnectorSpec } from '../../main/features/connectors/types'

async function main() {
  // --- registry completeness ------------------------------------------------------------------------------

  for (const [id, spec] of Object.entries(CONNECTOR_SPECS)) {
    assert.equal(spec.id, id, `spec id matches its registry key (${id})`)
    assert.ok(CONNECTOR_ADAPTERS[id], `adapter exists for ${id}`)
    assert.ok(spec.capabilities.validateConnection, `${id} declares validateConnection`)
    assert.ok(spec.capabilities.listTargets, `${id} declares listTargets`)
    for (const [name, cap] of Object.entries(spec.capabilities)) {
      if (cap.destructive) assert.equal(cap.kind, 'write', `${id}.${name} destructive capability must be a write`)
    }
  }
  assert.equal(CONNECTOR_SPECS.youtube.capabilities.deletePublication.destructive, true)
  assert.ok(CONNECTOR_SPECS.youtube.capabilities.listVideos, 'youtube declares listVideos')
  assert.ok(CONNECTOR_SPECS.youtube.capabilities.listPlaylists, 'youtube declares listPlaylists')
  assert.ok(CONNECTOR_SPECS.youtube.capabilities.addToPlaylist, 'youtube declares addToPlaylist')

  const ytClientId = CONNECTOR_SPECS.youtube.appCredentialFields.find((f) => f.key === 'clientId')!
  assert.equal(credentialFieldProblem(ytClientId, ''), 'OAuth client ID is required.')
  assert.match(credentialFieldProblem(ytClientId, 'not-a-client-id') ?? '', /apps\.googleusercontent\.com/)
  assert.equal(credentialFieldProblem(ytClientId, '123456-abcdef.apps.googleusercontent.com'), null)
  const ytSecret = CONNECTOR_SPECS.youtube.appCredentialFields.find((f) => f.key === 'clientSecret')!
  assert.equal(credentialFieldProblem(ytSecret, ''), 'OAuth client secret is required.')

  // --- YouTube metadata rules -----------------------------------------------------------------------------

  const valid = PublishVideoInput.safeParse({ videoPath: '/tmp/v.mp4', title: 'Hello', madeForKids: false })
  assert.ok(valid.success, 'minimal publish input parses (defaults fill the rest)')
  assert.equal(valid.data.visibility, 'private')
  assert.equal(valid.data.categoryId, '24')
  assert.equal(PublishVideoInput.safeParse({ videoPath: '/tmp/v.mp4', title: 'x'.repeat(101), madeForKids: false }).success, false)
  assert.equal(PublishVideoInput.safeParse({ videoPath: '/tmp/v.mp4', title: 'a < b', madeForKids: false }).success, false)
  assert.equal(
    PublishVideoInput.safeParse({ videoPath: '/tmp/v.mp4', title: 'ok', madeForKids: false, description: '>'.repeat(2) }).success,
    false,
  )
  assert.equal(tagsLength(['a b', 'c']), 7) // "a b" (3) quoted +2, one separator, c (1)
  assert.equal(tagsLength(['a', 'b']), 3) // two tags + one separator

  const update = buildUpdateResource(
    {
      id: 'vid',
      snippet: { title: 'Old', description: 'Old desc', tags: ['a'], categoryId: '22', defaultLanguage: 'en' },
      status: { privacyStatus: 'public', embeddable: true, publicStatsViewable: true, license: 'youtube', selfDeclaredMadeForKids: false },
    },
    { remoteId: 'vid', title: 'New' },
  )
  assert.equal((update.snippet as Record<string, unknown>).title, 'New')
  assert.equal((update.snippet as Record<string, unknown>).description, 'Old desc', 'omitted description is preserved, not wiped')
  assert.deepEqual((update.snippet as Record<string, unknown>).tags, ['a'])
  assert.equal((update.status as Record<string, unknown>).embeddable, true, 'omitted embeddable is preserved')

  const classified = classifyYouTubeError(403, { error: { errors: [{ reason: 'quotaExceeded', message: 'quota' }] } })
  assert.equal(classified.kind, 'quota')
  assert.equal(classifyYouTubeError(400, { error: { errors: [{ reason: 'uploadLimitExceeded' }] } }).kind, 'quota')
  assert.equal(classifyYouTubeError(403, { error: { errors: [{ reason: 'insufficientPermissions' }] } }).kind, 'reauth')
  assert.equal(
    classifyYouTubeError(403, { error: { errors: [{ reason: 'forbidden', message: 'video not owned' }] } }).kind,
    'rejected',
    'a video/channel-specific 403 must not mark the whole connection as needing reauth',
  )
  assert.equal(classifyYouTubeError(503, {}).kind, 'network')

  // --- runCapability: idempotency, read skip, 401 refresh-once, reauth ------------------------------------

  type Row = PublicationRecord & { key: string; input?: string; errorKind?: string | null }

  function harness(opts: { failOnce?: ConnectorError; reauth?: boolean } = {}) {
    const rows: Row[] = []
    const pub: { connection: { id: number; connectorId: string; status: 'active' | 'needs_reauth' } } = {
      connection: { id: 1, connectorId: 'fake', status: 'active' },
    }
    let calls = 0
    let tokenCalls = 0
    let reauthMarked = 0
    let keySeq = 0
    const spec: ConnectorSpec = {
      id: 'fake',
      label: 'Fake',
      description: '',
      setupSteps: [],
      docsUrl: '',
      appCredentialFields: [],
      auth: { kind: 'manual-token', hint: '' },
      capabilities: {
        ping: {
          kind: 'read',
          description: '',
          input: PublishVideoInput.pick({ title: true }),
          output: PublishVideoInput.pick({ title: true }),
        },
        publish: {
          kind: 'write',
          description: '',
          input: PublishVideoInput.pick({ title: true }),
          output: z.object({ remoteId: z.string(), url: z.string(), title: z.string() }),
        },
      },
    }
    const deps: RunDeps = {
      specs: { fake: spec },
      adapters: {
        fake: {
          async invoke(req) {
            calls += 1
            if (opts.failOnce && calls === 1) throw opts.failOnce
            return req.capability === 'publish'
              ? { remoteId: 'r1', url: 'https://example/r1', title: (req.input as { title: string }).title }
              : { title: (req.input as { title: string }).title }
          },
        },
      },
      store: {
        findByKey: (key) => rows.find((r) => r.key === key),
        insert: (row) => {
          const id = rows.length + 1
          rows.push({ id, key: row.idempotencyKey, status: 'running', result: null, input: row.input })
          return id
        },
        update: (id, patch: PublicationPatch) => {
          const row = rows.find((r) => r.id === id)
          if (row) Object.assign(row, patch)
        },
      },
      getConnection: () => pub.connection,
      getAppCredentials: () => ({}),
      accessToken: async (_cid, id, _spec, force) => {
        tokenCalls += 1
        if (opts.reauth) throw new ConnectorError('reauth', 'token dead')
        void id
        void force
        return 'tok'
      },
      markNeedsReauth: () => {
        reauthMarked += 1
        pub.connection.status = 'needs_reauth'
      },
      fetch: (async () => new Response('{}')) as typeof fetch,
      newIdempotencyKey: () => `auto-${++keySeq}`,
    }
    const store = { rows, pub }
    return { deps, store, counts: { calls: () => calls, tokenCalls: () => tokenCalls, reauthMarked: () => reauthMarked } }
  }

  {
    const { deps, store, counts } = harness()
    const out1 = await runCapability(deps, { connectionId: 1, capability: 'publish', input: { title: 'A' }, idempotencyKey: 'k1' })
    assert.deepEqual(out1, { remoteId: 'r1', url: 'https://example/r1', title: 'A' })
    const out2 = await runCapability(deps, { connectionId: 1, capability: 'publish', input: { title: 'A' }, idempotencyKey: 'k1' })
    assert.deepEqual(out2, out1)
    assert.equal(counts.calls(), 1, 'same idempotency key does not call the adapter twice')
    assert.equal(store.rows.length, 1)
    assert.equal(store.rows[0].status, 'done')

    await runCapability(deps, { connectionId: 1, capability: 'ping', input: { title: 'B' } })
    assert.equal(store.rows.length, 1, 'read capabilities are not recorded in the publications ledger')

    await assert.rejects(
      runCapability(deps, { connectionId: 1, capability: 'publish', input: {} as never, idempotencyKey: 'k2' }),
      (err: unknown) => err instanceof ConnectorError && err.kind === 'bad_request',
    )
    assert.equal(counts.calls(), 2, 'invalid input fails before the adapter')
  }

  {
    const { deps, counts } = harness({ failOnce: new ConnectorError('unauthorized', 'expired') })
    await runCapability(deps, { connectionId: 1, capability: 'ping', input: { title: 'C' } })
    assert.equal(counts.calls(), 2, '401 retries the capability once after a forced refresh')
    assert.equal(counts.tokenCalls(), 2, 'second attempt asks for a fresh token')
  }

  {
    const { deps, store, counts } = harness({ reauth: true })
    await assert.rejects(
      runCapability(deps, { connectionId: 1, capability: 'publish', input: { title: 'D' }, idempotencyKey: 'k3' }),
      (err: unknown) => err instanceof ConnectorError && err.kind === 'reauth',
    )
    assert.equal(store.rows[0].status, 'failed')
    assert.equal(store.rows[0].errorKind, 'reauth')
    assert.equal(counts.reauthMarked(), 1)
    assert.equal(store.pub.connection.status, 'needs_reauth')
  }

  // --- Resumable upload: 308 Range resumes, and the PUT reads 308 instead of erroring on a redirect ------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-upload-'))
    const file = path.join(dir, 'clip.mp4')
    fs.writeFileSync(file, Buffer.from('abcd'))
    let putCount = 0
    const puts: Array<{ redirect?: RequestRedirect; range?: string }> = []
    const stub = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('uploadType=resumable') && init?.method === 'POST') {
        return new Response(null, {
          status: 200,
          headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=test' },
        })
      }
      if (init?.method === 'PUT') {
        putCount += 1
        const headers = init.headers as Record<string, string>
        puts.push({ redirect: init.redirect, range: headers['Content-Range'] })
        if (putCount === 1) return new Response(null, { status: 308, headers: { range: 'bytes=0-1' } })
        return new Response(JSON.stringify({ id: 'vid-1', status: { privacyStatus: 'private', uploadStatus: 'uploaded' } }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error(`unexpected fetch ${u}`)
    }) as typeof fetch
    try {
      const result = await CONNECTOR_ADAPTERS.youtube.invoke({
        capability: 'publishVideo',
        input: { videoPath: file, title: 'Test', madeForKids: false },
        accessToken: 'token',
        appCredentials: {},
        fetch: stub,
      })
      assert.deepEqual(result, {
        remoteId: 'vid-1',
        url: 'https://youtu.be/vid-1',
        privacyStatus: 'private',
        uploadStatus: 'uploaded',
      })
      assert.equal(puts.length, 2)
      assert.equal(puts[0].range, 'bytes 0-3/4')
      assert.equal(puts[1].range, 'bytes 2-3/4', 'resumes at the byte after the Range header')
      assert.ok(
        puts.every((p) => p.redirect === 'manual'),
        'upload PUT uses redirect: manual so 308 Resume Incomplete is read, not treated as an error',
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  // --- TokenManager single-flight refresh -----------------------------------------------------------------

  {
    const saved: unknown[] = []
    let refreshFetches = 0
    let credential: { kind: 'oauth'; refreshToken: string } = { kind: 'oauth', refreshToken: 'r0' }
    const manager = new TokenManager({
      load: () => credential as never,
      save: (_id, c) => {
        credential = c as unknown as typeof credential
        saved.push(c)
      },
      appCredentials: () => ({ clientId: 'cid' }),
      fetch: (async () => {
        refreshFetches += 1
        await new Promise((r) => setTimeout(r, 10))
        return new Response(JSON.stringify({ access_token: 'new-token', expires_in: 3600, refresh_token: 'r1' }), { status: 200 })
      }) as unknown as typeof fetch,
      now: () => 1000,
    })
    const auth = { kind: 'oauth-loopback' as const, authorizeUrl: '', tokenUrl: 'https://t', scope: '' }
    const [a, b] = await Promise.all([manager.accessToken(1, 'fake', auth), manager.accessToken(1, 'fake', auth)])
    assert.equal(a, 'new-token')
    assert.equal(b, 'new-token')
    assert.equal(refreshFetches, 1, 'concurrent refreshes are single-flight')
    assert.equal(await manager.accessToken(1, 'fake', auth), 'new-token')
    assert.equal(refreshFetches, 1, 'the access token is cached in memory, not fetched again')
    assert.equal(saved.length, 1)
    assert.equal((saved[0] as { refreshToken: string }).refreshToken, 'r1', 'rotated refresh token is saved')
    assert.equal('accessToken' in (saved[0] as object), false, 'access token is never persisted')
    manager.forget(1)
    await manager.accessToken(1, 'fake', auth)
    assert.equal(refreshFetches, 2, 'forget drops the cached access token (disconnect/credential change)')

    credential = { kind: 'oauth', refreshToken: 'dead' }
    const bad = new TokenManager({
      load: () => credential as never,
      save: () => {},
      appCredentials: () => ({ clientId: 'cid' }),
      fetch: (async () =>
        new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), {
          status: 400,
        })) as unknown as typeof fetch,
      now: () => 1000,
    })
    await assert.rejects(bad.accessToken(1, 'fake', auth), (err: unknown) => err instanceof ConnectorError && err.kind === 'reauth')
  }

  console.log('connectors: ok')
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
