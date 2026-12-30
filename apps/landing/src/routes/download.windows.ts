import { createFileRoute, redirect } from '@tanstack/react-router'

import { WINDOWS_RELEASES_URL } from '@/lib/constants'
import { getLatestWindowsInstallerUrl } from '@/lib/release'

export const Route = createFileRoute('/download/windows')({
  beforeLoad: async () => {
    const installerUrl = await getLatestWindowsInstallerUrl()
    throw redirect({ href: installerUrl ?? WINDOWS_RELEASES_URL, statusCode: 302 })
  },
})
