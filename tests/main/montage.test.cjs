'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadMain } = require('../zernio/support/load-main.cjs')

const m = loadMain("export * from './src/shared/montage'")

function plan() {
  const cuts = [0, 40, 79, 119, 164]
  const shots = cuts.slice(0, -1).map((start, index) => ({
    index, start_frame: start, end_frame: cuts[index + 1], start_ms: Math.round(start * 1000 / 30), end_ms: Math.round(cuts[index + 1] * 1000 / 30),
    start_beat: index * 3 - 1, end_beat: index * 3 + 2, slot_kind: index === 0 ? 'opening' : 'low', energy: 0.5, hit: false, punch: false, ramp: false,
    moment: `m${index}`, source: index % 2, kind: 'video', crop: [0, 0, 100, 100], locked: false, score: 1, src_start_ms: 0, src_ms: 1000, ramp_at_ms: null, speed_after: 1
  }))
  return { version: 1, aspect: '9:16', fps: 30, size: [1080, 1920], seed: 0, target_ms: 5500, duration_ms: 5467, frames: 164,
    music: { bpm: 120, period_ms: 500, beats: [], downbeat_phase: 0, drops: [], phrases: [] }, shots, alternatives: ['a1', 'a2'] }
}

test('swap puts an alternative in the slot and returns the old moment to the pool', () => {
  const next = m.swapMoment(plan(), 1, 'a1')
  assert.equal(next.shots[1].moment, 'a1')
  assert.equal(next.shots[1].start_frame, 40)
  assert.deepEqual(next.alternatives, ['a2', 'm1'])
})

test('reorder exchanges moments, never timing, so cuts stay on beats', () => {
  const before = plan()
  const next = m.moveShot(before, 1, 1)
  assert.deepEqual(next.shots.map((s) => s.moment), ['m0', 'm2', 'm1', 'm3'])
  assert.deepEqual(next.shots.map((s) => [s.start_frame, s.end_frame]), before.shots.map((s) => [s.start_frame, s.end_frame]))
  assert.equal(m.moveShot(before, 0, -1), before)
})

test('remove merges the time into the previous shot (first shot: into the next)', () => {
  const next = m.removeShot(plan(), 2)
  assert.deepEqual(next.shots.map((s) => [s.start_frame, s.end_frame]), [[0, 40], [40, 119], [119, 164]])
  assert.deepEqual(next.shots.map((s) => s.index), [0, 1, 2])
  assert.equal(next.alternatives[0], 'm2')
  const first = m.removeShot(plan(), 0)
  assert.deepEqual(first.shots[0].start_frame, 0)
  assert.equal(first.shots[0].start_beat, -1)
  assert.equal(m.removeShot({ ...plan(), shots: plan().shots.slice(0, 1) }, 0).shots.length, 1)
})

test('locks travel with the moment and are sent by start frame', () => {
  const locked = m.toggleLock(plan(), 2)
  assert.deepEqual(m.lockedMoments(locked), [{ frame: 79, moment: 'm2' }])
  const moved = m.moveShot(locked, 2, -1)
  assert.deepEqual(m.lockedMoments(moved), [{ frame: 40, moment: 'm2' }])
})

test('input kinds and aspects', () => {
  assert.equal(m.montageInputKind('/a/IMG_1.MOV'), 'video')
  assert.equal(m.montageInputKind('/a/b.jpeg'), 'photo')
  assert.equal(m.montageInputKind('/a/b.heic'), null)
  assert.ok(m.isMontageAspect('4:5'))
  assert.ok(!m.isMontageAspect('3:4'))
})
