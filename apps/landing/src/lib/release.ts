const LATEST_RELEASE_API = 'https://api.github.com/repos/limehq/munkel/releases/latest'
const WINDOWS_LATEST_RELEASE_API = 'https://api.github.com/repos/limehq/munkel/releases/tags/windows-latest'

type CfInit = RequestInit & { cf?: { cacheTtl?: number; cacheEverything?: boolean } }

type Release = {
  tag_name: string
  assets: { name: string; browser_download_url: string }[]
}

const GITHUB_HEADERS = { 'User-Agent': 'munkel-landing', Accept: 'application/vnd.github+json' }

export async function getLatestRelease(): Promise<Release | null> {
  try {
    const init: CfInit = {
      headers: GITHUB_HEADERS,
      cf: { cacheTtl: 600, cacheEverything: true },
      signal: AbortSignal.timeout(3000),
    }
    const res = await fetch(LATEST_RELEASE_API, init)
    return res.ok ? ((await res.json()) as Release) : null
  } catch {
    return null
  }
}

export function parseLatestYmlPath(yml: string): string | null {
  const match = yml.match(/^path:\s*['"]?([^\r\n'"]+)['"]?\s*$/m)
  if (!match) return null
  const fileName = match[1].trim()
  if (!fileName || fileName.includes('/') || fileName.includes('\\') || !/\.exe$/i.test(fileName)) {
    return null
  }
  return fileName
}

export async function getLatestWindowsInstallerUrl(): Promise<string | null> {
  try {
    const init: CfInit = {
      headers: GITHUB_HEADERS,
      cf: { cacheTtl: 600, cacheEverything: true },
      signal: AbortSignal.timeout(3000),
    }
    const res = await fetch(WINDOWS_LATEST_RELEASE_API, init)
    if (!res.ok) return null
    const release = (await res.json()) as Release
    const latestYmlAsset = release.assets.find((asset) => asset.name === 'latest.yml')
    if (!latestYmlAsset) return null

    const ymlInit: CfInit = {
      headers: { 'User-Agent': 'munkel-landing' },
      cf: { cacheTtl: 600, cacheEverything: true },
      signal: AbortSignal.timeout(3000),
    }
    const ymlRes = await fetch(latestYmlAsset.browser_download_url, ymlInit)
    if (!ymlRes.ok) return null
    const fileName = parseLatestYmlPath(await ymlRes.text())
    if (!fileName) return null

    const installer = release.assets.find((asset) => asset.name === fileName)
    return installer?.browser_download_url ?? null
  } catch {
    return null
  }
}
