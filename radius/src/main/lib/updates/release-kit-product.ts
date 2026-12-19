import { releaseKitProduct } from '@sandbox-technologies/release-kit/desktop'
// Relative: build/radius-build-metadata.ts loads this file outside the app's path aliases.
import { ADE_UPDATE_CHANNEL, WRECKING_BALL_UPDATE_CHANNEL } from '../../../shared/updates/channels.ts'

export const radiusReleaseKitProduct = releaseKitProduct({
  key: 'radiusbrowser',
  appId: 'radiusbrowser',
  displayName: 'Radius Browser',
  productName: 'Radius',
  bundleId: 'com.inspector.radiusbrowser',
  channels: {
    stable: { public: true, requireConfirmation: true },
    nightly: { public: true },
    [WRECKING_BALL_UPDATE_CHANNEL]: { public: true },
    [ADE_UPDATE_CHANNEL]: { public: true },
    internal: { public: false },
  },
})
