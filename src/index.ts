import { createCommunityFeature } from './lib/community/index.ts'
import type { FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'

export default function createFeature({ dataDir, publish, consumeCommunityStartup }: FeatureRuntime) {
  return createCommunityFeature(dataDir, publish, consumeCommunityStartup)
}
