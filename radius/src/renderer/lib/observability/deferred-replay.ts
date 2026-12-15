import { addIntegration, replayIntegration } from '@sentry/electron/renderer'
import { privateReplayOptions } from './replay-policy'

export function installReplay() {
  addIntegration(replayIntegration(privateReplayOptions))
}
