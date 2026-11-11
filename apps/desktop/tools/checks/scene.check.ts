/**
 * scene.ts is the one description of a clip's look; two renderers consume it —
 * ffmpeg expressions for the export, sampled numbers for the editor's monitor.
 * This asserts they cannot disagree, by evaluating ffmpeg's own expression
 * strings as JS (they are pure arithmetic in `t`) and comparing them to the
 * sampler frame for frame.
 *
 * It also pins the expressions against a golden captured BEFORE the two
 * renderers were unified, so the refactor provably did not change one frame of
 * the exported video, and pins the clip plan's ordering rules.
 */
import assert from 'node:assert/strict'
import {
  buildScene,
  sampleScene,
  sampleTrack,
  sceneExpr,
  sceneFade,
  track,
  trackExpr,
  transitionFilter,
  type SceneClip,
} from '../../main/features/video/scene'
import { planClips, estimateSpeechSeconds, type ClipInput } from '../../main/features/video/clipPlan'
import { VIDEO_EFFECTS, type VideoEffect } from '../../main/features/video/effects'
import { LANDSCAPE, VERTICAL } from '../../main/features/video/kenBurnsGeometry'

/** ffmpeg's expression evaluator, for the subset these expressions use (arithmetic in `t`, plus `min`). */
const evalExpr = (expr: string, t: number): number =>
  (new Function('t', 'min', `return ${expr}`) as (t: number, min: typeof Math.min) => number)(t, Math.min)

const clip = (over: Partial<SceneClip> = {}): SceneClip => ({
  duration: 2.5,
  emotion: 'neutral',
  direction: 'left-right',
  zoomDirection: 'in',
  crossfadeDur: 0,
  effect: 'auto',
  ...over,
})

// ── The animation primitive: one Track, two evaluators ─────────────────────
for (const tr of [track(10, 90), track(90, 10), track(5, 5), track(0, 100, 'linear'), track(0, 100, 'ease-out'), track(1, 1.15, 'snap')]) {
  for (const duration of [0.05, 2.5, 6.4]) {
    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
      const t = duration * frac
      assert.ok(
        Math.abs(sampleTrack(tr, duration, t) - evalExpr(trackExpr(tr, duration), t)) < 1e-9,
        `track ${JSON.stringify(tr)} d=${duration} t=${t}: sampler and ffmpeg disagree`,
      )
    }
  }
}
// A zero-length clip must not divide by zero on either side.
assert.equal(sampleTrack(track(0, 100), 0, 0), 0)
assert.equal(evalExpr(trackExpr(track(0, 100), 0), 0), 0)

// ── Whole scenes ───────────────────────────────────────────────────────────
const SHAPES: Array<[number, number, string]> = [
  [1200, 700, 'wide'],
  [800, 1600, 'tall — vertical pan'],
  [900, 950, 'near-square'],
  [1080, 1920, '9:16 frame'],
  [700, 2600, 'very tall — rides a vertical frame'],
]
const CASES: Array<[string, 'in' | 'out']> = [
  ['neutral', 'in'],
  ['hype', 'in'],
  ['sadness', 'out'],
  ['tension', 'in'],
  ['warmth', 'in'],
]

const EFFECTS: VideoEffect[] = ['auto', ...VIDEO_EFFECTS]

let compared = 0
for (const frame of [LANDSCAPE, VERTICAL])
  for (const [imgW, imgH, shape] of SHAPES) {
    for (const [emotion, zoomDirection] of CASES) {
      for (const direction of ['left-right', 'right-left'] as const) {
        for (const effect of EFFECTS) {
          for (const duration of [0.05, 2.5, 6.4]) {
            const scene = buildScene(imgW, imgH, clip({ emotion, zoomDirection, direction, duration, effect, frame }))
            const expr = sceneExpr(scene)
            for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
              const t = duration * frac
              const { layer } = sampleScene(scene, t)
              const label = `${frame.layout}/${shape}/${emotion}/${direction}/${effect}/d=${duration}/t=${t}`
              const pairs: Array<[string, number, string]> = [
                ['w', layer.width, expr.w],
                ['h', layer.height, expr.h],
                ['x', layer.x, expr.x],
                ['y', layer.y, expr.y],
              ]
              for (const [axis, sampled, e] of pairs) {
                const fromFfmpeg = evalExpr(e, t)
                assert.ok(Math.abs(sampled - fromFfmpeg) < 1e-9, `${label}: monitor ${axis}=${sampled} but ffmpeg evaluates ${fromFfmpeg}`)
                compared++
              }
            }
          }
        }
      }
    }
  }

// The panel sits inside its layer by the shadow padding, at the same zoom.
{
  const scene = buildScene(1200, 700, clip())
  const f = sampleScene(scene, 1.25)
  const pad = scene.panel.shadow.pad * f.zoom
  assert.ok(Math.abs(f.content.x - (f.layer.x + pad)) < 1e-9, 'panel must be inset by the shadow pad')
  assert.ok(Math.abs(f.content.width - scene.panel.content.width * f.zoom) < 1e-9, 'panel content scales with the layer')
}

// ── Transitions ────────────────────────────────────────────────────────────
{
  const none = buildScene(1200, 700, clip({ crossfadeDur: 0 }))
  assert.equal(none.transition, null, 'the first clip of a chapter fades from nothing')
  assert.equal(transitionFilter(none), null)
  assert.equal(sceneFade(none, 0), 0)

  const fading = buildScene(1200, 700, clip({ crossfadeDur: 0.2 }))
  assert.equal(transitionFilter(fading), 'fade=t=in:st=0:d=0.2')
  assert.equal(sceneFade(fading, 0), 1, 'starts fully black')
  assert.equal(sceneFade(fading, 0.1), 0.5)
  assert.equal(sceneFade(fading, 0.2), 0, 'clear once the fade is done')
  assert.equal(sceneFade(fading, 1), 0)
  assert.equal(sampleScene(fading, 0).fadeColor, '#000')

  // A flash wins over the crossfade: a short's cut on a hit.
  const flash = buildScene(1200, 700, clip({ crossfadeDur: 0.2, flash: true }))
  assert.equal(transitionFilter(flash), 'fade=t=in:st=0:d=0.22:color=white')
  assert.equal(sceneFade(flash, 0), 1, 'starts fully white')
  assert.equal(sceneFade(flash, 0.22), 0)
  assert.equal(sampleScene(flash, 0).fadeColor, '#fff')
}

// ── Snap: most of the zoom on the attack (in seconds), the rest drifting ────
{
  const snap = buildScene(1200, 700, clip({ effect: 'snap', duration: 3 })).panel
  const z = (t: number) => sampleTrack(snap.zoom, 3, t)
  assert.equal(z(0), 1)
  assert.ok(Math.abs(z(0.35) - (1 + 0.12 + 0.03 * (0.35 / 3))) < 1e-9, `+12 % lands on the attack, got ${z(0.35)}`)
  assert.ok(Math.abs(z(3) - 1.15) < 1e-9, 'and +3 % drifts in by the end')
  assert.equal(snap.x.from, snap.x.to, 'snap must not pan')
}

// ── Full-bleed (vertical): the panel spans the frame, the backdrop covers it ─
{
  const wide = buildScene(1200, 700, clip({ frame: VERTICAL }))
  assert.deepEqual(wide.frame, VERTICAL)
  assert.equal(wide.panel.content.width, 1080, 'the panel spans the frame width')
  assert.equal(wide.panel.layer.width, 1080, 'no shadow card around it')
  assert.equal(wide.panel.shadow.alpha, 0)
  assert.equal(wide.panel.y.from, Math.trunc((1920 - 630) / 2), 'a short panel sits centred')
  assert.equal(wide.panel.x.from, wide.panel.x.to, 'no sideways pan: it would show the backdrop edge')
  const bg = wide.background
  assert.ok(bg.fill.width >= 1080 && bg.fill.height >= 1920, 'the backdrop covers the frame')
  assert.deepEqual(bg.pad, { top: 0, bottom: 0 }, 'never black bars')
  assert.equal(bg.cropLeft, Math.trunc((bg.fill.width - 1080) / 2), 'centred sideways')
  assert.equal(bg.blurSigma, 40)
  assert.equal(bg.brightness, 0.42)

  const tall = buildScene(700, 2600, clip({ frame: VERTICAL, effect: 'vertical-pan' })).panel
  assert.equal(tall.content.height, Math.round(2600 * (1080 / 700)))
  assert.equal(tall.y.from, 0, 'rides from the top')
  assert.equal(tall.y.to, 1920 - tall.layer.height, 'to the bottom edge')

  const exact = buildScene(1080, 1920, clip({ frame: VERTICAL, effect: 'none' })).panel
  assert.deepEqual([exact.x.from, exact.y.from, exact.layer.width, exact.layer.height], [0, 0, 1080, 1920], 'a 9:16 frame fills the screen')
}

// ── Regression: the exported video must not have moved ─────────────────────
// Captured from kenBurnsExpr before scene.ts existed. The expression STRINGS
// are allowed to change shape; the values ffmpeg computes from them are not.
const GOLDEN: Array<[number, number, SceneClip, { w: string; h: string; x: string; y: string }]> = [
  [
    1200,
    700,
    clip({ emotion: 'neutral', zoomDirection: 'in', direction: 'left-right', duration: 2.5 }),
    {
      w: '(1731*(1+(0.030000000000000027)*(((t/2.5))*((t/2.5))*(3-2*((t/2.5))))))',
      h: '(1020*(1+(0.030000000000000027)*(((t/2.5))*((t/2.5))*(3-2*((t/2.5))))))',
      x: '((94+(-(60/2)+(60*(((t/2.5))*((t/2.5))*(3-2*((t/2.5)))))))-(((1731*(1+(0.030000000000000027)*(((t/2.5))*((t/2.5))*(3-2*((t/2.5))))))-1731)/2))',
      y: '(30-(((1020*(1+(0.030000000000000027)*(((t/2.5))*((t/2.5))*(3-2*((t/2.5))))))-1020)/2))',
    },
  ],
  [
    800,
    1600,
    clip({ emotion: 'sadness', zoomDirection: 'out', direction: 'right-left', duration: 6.4 }),
    {
      w: '(661*(1+(0.020000000000000018)*(((t/6.4))*((t/6.4))*(3-2*((t/6.4))))))',
      h: '(1298*(1+(0.020000000000000018)*(((t/6.4))*((t/6.4))*(3-2*((t/6.4))))))',
      x: '((629+((60/2)-(60*(((t/6.4))*((t/6.4))*(3-2*((t/6.4)))))))-(((661*(1+(0.020000000000000018)*(((t/6.4))*((t/6.4))*(3-2*((t/6.4))))))-661)/2))',
      y: '((-218*(((t/6.4))*((t/6.4))*(3-2*((t/6.4)))))-(((1298*(1+(0.020000000000000018)*(((t/6.4))*((t/6.4))*(3-2*((t/6.4))))))-1298)/2))',
    },
  ],
  [
    900,
    950,
    clip({ emotion: 'hype', zoomDirection: 'in', direction: 'left-right', duration: 0.05 }),
    {
      w: '(967*(1+(0.07000000000000006)*(((t/0.05))*((t/0.05))*(3-2*((t/0.05))))))',
      h: '(1020*(1+(0.07000000000000006)*(((t/0.05))*((t/0.05))*(3-2*((t/0.05))))))',
      x: '((476+(-(60/2)+(60*(((t/0.05))*((t/0.05))*(3-2*((t/0.05)))))))-(((967*(1+(0.07000000000000006)*(((t/0.05))*((t/0.05))*(3-2*((t/0.05))))))-967)/2))',
      y: '(30-(((1020*(1+(0.07000000000000006)*(((t/0.05))*((t/0.05))*(3-2*((t/0.05))))))-1020)/2))',
    },
  ],
]

for (const [imgW, imgH, c, golden] of GOLDEN) {
  const expr = sceneExpr(buildScene(imgW, imgH, c))
  for (let step = 0; step <= 20; step++) {
    const t = (c.duration * step) / 20
    for (const axis of ['w', 'h', 'x', 'y'] as const) {
      const before = evalExpr(golden[axis], t)
      const after = evalExpr(expr[axis], t)
      assert.ok(
        Math.abs(before - after) < 1e-9,
        `${imgW}x${imgH} ${c.emotion} t=${t}: ${axis} was ${before} before the scene refactor, now ${after}`,
      )
      compared++
    }
  }
}

// ── Explicit effects: each touches only the axis its name promises ─────────
{
  const none = buildScene(1200, 700, clip({ effect: 'none' })).panel
  assert.deepEqual(none.zoom, { from: 1, to: 1, ease: 'linear' })
  assert.equal(none.x.from, none.x.to, 'no effect must not pan')
  assert.equal(none.y.from, none.y.to, 'no effect must not pan')

  const pushIn = buildScene(1200, 700, clip({ effect: 'push-in' })).panel
  assert.ok(pushIn.zoom.to > pushIn.zoom.from, 'push-in must grow')
  assert.equal(pushIn.x.from, pushIn.x.to, 'push-in must not pan')

  const pullBack = buildScene(1200, 700, clip({ effect: 'pull-back' })).panel
  assert.ok(pullBack.zoom.to < pullBack.zoom.from, 'pull-back must shrink')

  const fastSlow = buildScene(1200, 700, clip({ effect: 'fast-slow-pullback' })).panel
  assert.equal(fastSlow.zoom.ease, 'ease-out')
  assert.ok(fastSlow.zoom.to < fastSlow.zoom.from, 'fast-slow-pullback must shrink')

  const sweep = buildScene(1200, 700, clip({ effect: 'sweep' })).panel
  assert.equal(sweep.zoom.from, sweep.zoom.to, 'sweep must not zoom')
  assert.notEqual(sweep.x.from, sweep.x.to, 'sweep must pan')

  const verticalPan = buildScene(800, 1600, clip({ effect: 'vertical-pan' })).panel
  assert.equal(verticalPan.zoom.from, verticalPan.zoom.to, 'vertical-pan must not zoom')
  assert.equal(verticalPan.x.from, verticalPan.x.to, 'vertical-pan must not pan horizontally')
}

// The background parameters both backends read must survive the refactor too.
{
  const bg = buildScene(800, 1600, clip()).background
  assert.equal(bg.kind, 'blur-fill')
  assert.equal(bg.blurSigma, 14)
  assert.equal(bg.brightness, 0.45)
  assert.equal(bg.fill.width, 1920, 'the backdrop fills the frame width')
  assert.equal(bg.fill.height, 3840)
  assert.equal(bg.cropTop, 1380, 'a taller-than-frame backdrop is centre-cropped')
  assert.deepEqual(bg.pad, { top: 0, bottom: 0 })
}

// ── Clip plan ──────────────────────────────────────────────────────────────

const panel = (over: Partial<ClipInput> & { panelIndex: number }): ClipInput => ({
  panelId: over.panelIndex * 10,
  narration: 'a line worth hearing',
  emotion: 'neutral',
  audioDurationSeconds: 2,
  appliedPause: 0.5,
  hasBbox: true,
  effect: '',
  ...over,
})

{
  const plan = planClips([
    panel({ panelIndex: 1 }),
    panel({ panelIndex: 2, narration: '   ' }), // narration stage cut it
    panel({ panelIndex: 3 }),
    panel({ panelIndex: 4, hasBbox: false }),
    panel({ panelIndex: 5, emotion: 'sadness' }),
  ])

  assert.deepEqual(
    plan.clips.map((c) => c.panelIndex),
    [1, 3, 5],
    'empty narration and missing bbox must be cut, exactly as collectValidPanels did',
  )
  assert.deepEqual(
    plan.excluded.map((e) => [e.panelIndex, e.reason]),
    [
      [2, 'no-narration'],
      [4, 'no-bbox'],
    ],
    'the editor needs to know WHY a panel was excluded',
  )

  // Direction alternates over kept clips, not panel indexes — otherwise a cut
  // panel hands two neighbours the same pan.
  assert.deepEqual(
    plan.clips.map((c) => c.direction),
    ['left-right', 'right-left', 'left-right'],
  )

  assert.equal(plan.clips[2].zoomDirection, 'out', 'sadness pulls back')
  assert.equal(plan.clips[0].crossfadeDur, 0, 'the first clip has nothing to fade from')
  assert.ok(plan.clips[1].crossfadeDur > 0, 'later clips fade in')

  // Duration is pause + speech, and starts are the running sum — the timeline's
  // total has to be the video's real runtime.
  assert.equal(plan.clips[0].duration, 2.5)
  assert.equal(plan.clips[0].start, 0)
  assert.equal(plan.clips[1].start, 2.5)
  assert.equal(plan.totalDuration, 7.5)

  // A PlannedClip must be usable as a SceneClip with no adapter.
  const scene = buildScene(1200, 700, plan.clips[1])
  assert.equal(scene.duration, plan.clips[1].duration)
  assert.equal(scene.transition?.duration, plan.clips[1].crossfadeDur)
}

// humor has no zoom range of its own; it must land on neutral, not undefined.
assert.equal(planClips([panel({ panelIndex: 1, emotion: 'humor' })]).clips[0].emotion, 'neutral')

// No wav yet (TTS hasn't run): the panel still renders, on an estimate.
{
  const [c] = planClips([panel({ panelIndex: 1, audioDurationSeconds: null, appliedPause: null, narration: 'one two three four' })]).clips
  assert.equal(c.estimated, true, 'an estimated duration must be flagged for the UI')
  assert.ok(Math.abs(c.duration - estimateSpeechSeconds('one two three four')) < 1e-9)
  assert.ok(c.duration > 1 && c.duration < 2.5, `4 words at 164wpm, got ${c.duration}s`)
}

console.log(`scene.check: OK (${compared} monitor/ffmpeg + pre-refactor comparisons)`)
