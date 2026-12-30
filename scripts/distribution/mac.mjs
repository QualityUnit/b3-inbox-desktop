import { sign } from '@electron/osx-sign'
import path from 'node:path'
const app = path.resolve('b3.inbox.app')
await sign({
  app,
  platform: 'darwin',
  type: 'distribution',
  identity: 'Developer ID Application: Quality Unit s.r.o. (G9H2Z8LHX9)',
  preAutoEntitlements: false,
  preEmbedProvisioningProfile: false,
  optionsForFile: (p) => ({
    hardenedRuntime: true,
    ...(path.resolve(p) === app
      ? {
          entitlements: [
            'com.apple.security.cs.allow-jit',
            'com.apple.security.device.audio-input',
            'com.apple.security.device.camera',
          ],
        }
      : {}),
  }),
})
