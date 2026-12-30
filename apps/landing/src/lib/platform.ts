import { useEffect, useState } from 'react'

import { DOWNLOAD_URL, WINDOWS_DOWNLOAD_URL } from '@/lib/constants'

export type Platform = 'macos' | 'windows'

export function detectPlatform(): Platform {
  if (typeof navigator === 'undefined') return 'macos'
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const hint = nav.userAgentData?.platform ?? nav.userAgent ?? nav.platform ?? ''
  return /win/i.test(hint) ? 'windows' : 'macos'
}

export function useDetectedPlatform(): Platform {
  const [platform, setPlatform] = useState<Platform>('macos')
  useEffect(() => {
    setPlatform(detectPlatform())
  }, [])
  return platform
}

export function platformDownloadInfo(platform: Platform) {
  if (platform === 'windows') {
    return {
      label: 'Windows',
      href: WINDOWS_DOWNLOAD_URL,
      otherPlatform: 'macos' as const,
      otherLabel: 'macOS',
      otherHref: DOWNLOAD_URL,
    }
  }
  return {
    label: 'macOS',
    href: DOWNLOAD_URL,
    otherPlatform: 'windows' as const,
    otherLabel: 'Windows',
    otherHref: WINDOWS_DOWNLOAD_URL,
  }
}
