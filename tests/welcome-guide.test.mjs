import { test } from 'node:test'
import assert from 'node:assert/strict'
import { migrateWelcomeGuideStatus, guideExitStatus } from '../src/shared/welcomeGuide.ts'
test('fresh install sees guide and legacy settings never receive it silently', () => {
  assert.equal(migrateWelcomeGuideStatus(undefined, false), 'pending')
  assert.equal(migrateWelcomeGuideStatus(undefined, true), 'dismissed')
  for (const status of ['pending', 'dismissed', 'complete']) {
    assert.equal(migrateWelcomeGuideStatus(status, true), status)
  }
})
test('skipping without opt-out does not change persistent state; completing or opt-out does', () => {
  assert.equal(guideExitStatus(false, false), undefined)
  assert.equal(guideExitStatus(false, true), 'dismissed')
  assert.equal(guideExitStatus(true, false), 'complete')
})
