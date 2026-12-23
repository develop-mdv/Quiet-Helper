import type { WelcomeGuideStatus } from './types'

/** Older profiles already have their own configuration; do not interrupt them. */
export function migrateWelcomeGuideStatus(value: unknown, existingProfile: boolean): WelcomeGuideStatus {
  if (value === 'pending' || value === 'dismissed' || value === 'complete') return value
  return existingProfile ? 'dismissed' : 'pending'
}

export function guideExitStatus(
  completed: boolean, dontShowAgain: boolean
): WelcomeGuideStatus | undefined {
  return completed ? 'complete' : dontShowAgain ? 'dismissed' : undefined
}
