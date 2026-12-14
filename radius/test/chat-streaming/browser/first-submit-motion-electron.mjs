import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import console from 'node:console'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'

app.setPath('userData', process.argv[3])
const timeout = setTimeout(() => app.exit(1), 30000)
app.whenReady().then(async () => {
  app.dock?.hide()
  const window = new BrowserWindow({
    show: false, width: 900, height: 700,
    webPreferences: { backgroundThrottling: false, offscreen: true },
  })
  await window.loadURL(process.argv[2])
  window.webContents.debugger.attach('1.3')
  const results = []
  for (const height of [700, 1200]) {
    window.setSize(900, height)
    for (const reduced of [false, true]) {
      await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }],
      })
      for (const confirmAt of [40, 100, 560]) {
        const result = await window.webContents.executeJavaScript(`window.runFirstSubmitMotion(${confirmAt})`)
        results.push(result)
        assert.equal(result.reduced, reduced)
        assert.deepEqual(result.timings, reduced ? [] : [{ duration: 80, delay: 0, easing: 'cubic-bezier(0.33, 0, 0.2, 1)' }],
          'The message enters once at the shared interaction speed unless motion is reduced')
        assert.equal(result.fadeDuration, 80, 'Use the shared interaction duration for the response fade')
        assert.deepEqual(result.responseTimings.map(({ duration, delay }) => ({ duration, delay })),
          reduced ? [] : [{ duration: 80, delay: result.duration }], 'Fade Thinking after the message settles')
        assert.ok(result.sameRow && result.sameBubble, 'Acceptance must preserve the mounted message')
        assert.ok(result.sameAnimations, 'Start-screen cleanup must not restart the message entrance')
        assert.ok(result.historicalRowClips, 'Restore row clipping before another turn follows it')
        if (!reduced) {
          assert.ok(Math.abs(result.path[0].top - result.sourceTop) < 0.01, 'Entrance begins at the composer in page coordinates')
          assert.ok(result.path[0].top - result.path[4].top > 360, 'Travel is not clamped to a small local offset')
          assert.equal(result.path[0].opacity, 0)
          for (let i = 1; i < result.path.length && result.path[i].time <= result.duration; i++) {
            assert.ok(result.path[i].top < result.path[i - 1].top, 'Message rises continuously across the page')
            assert.ok(result.path[i].opacity > result.path[i - 1].opacity, 'Message fades in during the rise')
          }
        }
        for (const point of result.path) {
          const expectedResponseVisibility = reduced || point.time > result.duration ? 'visible' : 'hidden'
          assert.equal(point.responseVisibility, expectedResponseVisibility, 'Reveal the response only when the message reaches its destination')
          assert.equal(point.responseChildVisibility, expectedResponseVisibility, 'The actual Thinking content inherits the reveal gate')
          assert.match(point.responseText, /Thinking/, 'Exercise the real pending-run indicator')
          assert.equal(point.responseDisplay, 'block', 'Opacity must apply to a real response box')
          assert.equal(point.responseHeight, result.path[0].responseHeight, 'Fading in must preserve reserved response layout')
          if (reduced || point.time >= result.duration + result.fadeDuration) {
            assert.equal(point.responseOpacity, 1)
          } else if (point.time <= result.duration) {
            assert.equal(point.responseOpacity, 0)
          } else {
            assert.ok(point.responseOpacity > 0 && point.responseOpacity < 1, 'Thinking fades in rather than switching on')
            assert.equal(point.top, result.final.top, 'The message is stationary throughout the response fade')
          }
          assert.ok(point.visibleAcrossPage, 'Message is not clipped to its final transcript row')
          assert.equal(point.transforms[0], 'none', 'Do not animate both the row and the bubble')
          assert.deepEqual(point.scale, [1, 1], 'Keep text at its natural size')
          if (reduced) {
            assert.equal(point.top, result.final.top)
            assert.equal(point.opacity, 1)
          }
        }
        for (const stage of ['before', 'afterConfirmation', 'afterCleanup', 'settled', 'final']) {
          assert.equal(result[stage].transforms[0], 'none', 'No compounded lift')
          assert.deepEqual(result[stage].scale, [1, 1], 'No scaled text')
        }
        assert.equal(result.afterConfirmation.top, result.before.top, 'Acceptance must not interrupt the rise')
        assert.equal(result.afterCleanup.top, result.before.top, 'Logo cleanup must not interrupt the rise')
        assert.equal(result.final.translationY, 0)
        assert.equal(result.afterConfirmation.opacity, result.before.opacity)
        assert.equal(result.afterCleanup.opacity, result.before.opacity)
        assert.equal(result.afterConfirmation.responseVisibility, result.before.responseVisibility, 'Acceptance must not restart response reveal')
        assert.equal(result.afterCleanup.responseVisibility, result.before.responseVisibility, 'Logo cleanup must not reveal Thinking early')
        assert.equal(result.afterConfirmation.responseOpacity, result.before.responseOpacity, 'Acceptance must not restart the fade')
        assert.equal(result.afterCleanup.responseOpacity, result.before.responseOpacity, 'Cleanup must not restart the fade')
        assert.equal(result.final.responseVisibility, 'visible')
        assert.equal(result.settled.opacity, 1)
        assert.equal(result.final.opacity, 1)
      }
      const composer = await window.webContents.executeJavaScript('window.runComposerMotion()')
      assert.deepEqual(composer.map(sample => sample.height), [179, 139, 116.5, 176.5, 116.5])
      for (const sample of composer) {
        assert.equal(sample.bottom, height, 'The composer stays docked during submission and resizing')
        assert.equal(sample.transform, 'none')
        assert.equal(sample.animating, false)
        assert.equal(sample.inset, `${Math.ceil(sample.height)}px`)
        if (!reduced) assert.match(sample.transition, /^bottom 0\.18s/, 'Preserve bottom adjustment timing')
      }
    }
  }
  clearTimeout(timeout)
  process.stdout.write(`FIRST_SUBMIT_MOTION=${JSON.stringify(results)}\n`, () => app.exit(0))
}).catch((error) => {
  console.error(error.stack ?? String(error))
  app.exit(1)
})
