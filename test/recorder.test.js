// End-to-end recording with a fake doorbell: ffmpeg streams generated video, and stop()
// behaves like ring-client-api (reports "ended" at once, then ffmpeg finishes the file).
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ReplaySubject } from 'rxjs'
import { ClipSession } from '../src/clip-session.js'
import { findFfmpeg } from '../src/config.js'
import { record } from '../src/recorder.js'

const ffmpeg = await findFfmpeg()

function fakeCamera() {
  return {
    id: 'fake',
    async streamVideo({ output }) {
      const onCallEnded = new ReplaySubject(1)
      let ff = null
      let stopped = false
      // Video only starts 2 s after it's asked for, like a slow ffmpeg start on Windows.
      const startTimer = setTimeout(() => {
        ff = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15',
          '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '45', ...output]) // keyframe every 3 s, like Ring
        ff.on('exit', () => onCallEnded.next())
      }, 2000)
      // Like ring-client-api on Windows: report 'ended' at once and kill ffmpeg outright, so it
      // can't finish the file. The clip must still play and be (nearly) full length.
      const stop = () => {
        if (stopped) return
        stopped = true
        clearTimeout(startTimer)
        onCallEnded.next()
        ff?.kill('SIGKILL')
      }
      return { onCallEnded, stop }
    },
  }
}

// Seconds of video, from the "time=" ffmpeg reports after decoding the whole file.
function duration(file) {
  const { stderr } = spawnSync(ffmpeg, ['-i', file, '-f', 'null', '-'], { encoding: 'utf8' })
  return stderr.match(/time=([\d:.]+)/g).pop().slice(5).split(':').reduce((a, v) => a * 60 + Number(v), 0)
}

test('a ring during a motion clip extends it and makes it a ring clip', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doorbell-rec-'))
  const session = new ClipSession('motion', { dingSeconds: 6, motionSeconds: 3, maxSeconds: 8 })
  // The ring comes 1.5 s into the video (video may take a moment to start, more on Windows).
  const ringLater = setInterval(() => { if (session.startedAt && Date.now() - session.startedAt >= 1500) { clearInterval(ringLater); session.extend('ding') } }, 50)
  const { clip, thumb } = await record(fakeCamera(), session, { ffmpeg, recordingsDir: dir, maxClipSeconds: 8, log: () => {} })

  assert.match(path.basename(clip), /^\d{6}_ding_fake\.mp4$/)
  assert.ok(fs.existsSync(thumb), 'thumbnail made')
  const secs = duration(clip)
  assert.ok(secs > 6.5 && secs < 9, `clip is ${secs}s, expected ~7.5s (~8.5s on Windows)`)
  assert.deepEqual(fs.readdirSync(path.dirname(clip)).filter((f) => !f.endsWith('.jpg')), [path.basename(clip)], 'renamed, not copied; no temp file left')
  const head = fs.readFileSync(clip).subarray(0, 64 * 1024)
  assert.ok(head.includes('moov') && !fs.readFileSync(clip).includes('moof'), 'regular MP4 with its index at the front')
})

// A camera whose live view fails in the given ways first ('refused': Ring unreachable,
// 'empty': the call ends with no video, 'silent': connects but never sends video), then works.
function flakyCamera(failures) {
  const working = fakeCamera()
  const calls = []
  return {
    id: 'fake',
    calls,
    async streamVideo(opts) {
      const how = failures[calls.length] ?? 'works'
      calls.push(how)
      if (how === 'refused') throw new Error('fetch failed')
      if (how === 'works') return working.streamVideo(opts)
      const onCallEnded = new ReplaySubject(1)
      if (how === 'empty') setTimeout(() => onCallEnded.next(), 200)
      return { onCallEnded, stop: () => onCallEnded.next() }
    },
  }
}

test('no video from the doorbell: asks for a new live view and saves the clip', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doorbell-rec-'))
  const camera = flakyCamera(['refused', 'empty'])
  const session = new ClipSession('motion', { dingSeconds: 6, motionSeconds: 3, maxSeconds: 8 })
  const lines = []
  const { clip } = await record(camera, session, { ffmpeg, recordingsDir: dir, maxClipSeconds: 8, log: (m) => lines.push(m) })
  assert.deepEqual(camera.calls, ['refused', 'empty', 'works'])
  assert.ok(duration(clip) > 2.5, 'the retry recorded a full clip')
  assert.match(lines.join('\n'), /live view failed: fetch failed .*attempt 2 of 3/)
  assert.match(lines.join('\n'), /no video received .*attempt 3 of 3/)
})

test('no video three times: gives up quickly and leaves no file behind', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doorbell-rec-'))
  const camera = flakyCamera(['empty', 'empty', 'empty'])
  const session = new ClipSession('motion', { dingSeconds: 6, motionSeconds: 3, maxSeconds: 8 })
  const t0 = Date.now()
  await assert.rejects(record(camera, session, { ffmpeg, recordingsDir: dir, maxClipSeconds: 8, log: () => {} }),
    /no video received from the doorbell \(tried 3 times\)/)
  assert.equal(camera.calls.length, 3)
  assert.ok(Date.now() - t0 < 20_000, `took ${Date.now() - t0} ms: no 30 s waits for a file that never came`)
  const files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.mp4'))
  assert.deepEqual(files, [])
})

test('no retry once the clip time is up (the visitor has gone)', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doorbell-rec-'))
  const camera = flakyCamera(['silent'])
  const session = new ClipSession('motion', { dingSeconds: 2, motionSeconds: 2, maxSeconds: 2 })
  await assert.rejects(record(camera, session, { ffmpeg, recordingsDir: dir, maxClipSeconds: 2, log: () => {} }),
    /^Error: no video received from the doorbell$/)
  assert.deepEqual(camera.calls, ['silent'])
})
