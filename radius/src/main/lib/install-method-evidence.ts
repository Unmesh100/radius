// Works out how this copy of Radius reached the Mac from what the install left
// behind. No Electron here, so it can be tested on its own.

/** `website`, `install-script` and `homebrew` match the website's download event. */
export const INSTALL_METHODS = ['website', 'install-script', 'homebrew', 'development', 'unknown'] as const
export type InstallMethod = (typeof INSTALL_METHODS)[number]

/** install.sh writes this attribute on the bundle it installs. */
export const INSTALL_METHOD_ATTRIBUTE = 'com.inspector.radiusbrowser.install-method'
const QUARANTINE_ATTRIBUTE = 'com.apple.quarantine'
const MARKED_INSTALL_METHODS = new Set<InstallMethod>(['install-script', 'homebrew'])

export function isInstallMethod(value: unknown): value is InstallMethod {
  return typeof value === 'string' && (INSTALL_METHODS as readonly string[]).includes(value)
}

export type InstallEvidence = {
  isPackaged: boolean
  /** Output of `xattr -l <bundle>`: one `name: value` line per attribute. */
  bundleAttributes: string
  /** Homebrew keeps a Caskroom folder for every cask it installed. */
  hasHomebrewCaskroom: boolean
}

function attributeValue(listing: string, name: string): string | undefined {
  const prefix = `${name}:`
  const line = listing.split('\n').find(candidate => candidate.startsWith(prefix))
  return line === undefined ? undefined : line.slice(prefix.length).trim()
}

export function resolveInstallMethod(evidence: InstallEvidence): InstallMethod {
  if (!evidence.isPackaged) return 'development'

  const marked = attributeValue(evidence.bundleAttributes, INSTALL_METHOD_ATTRIBUTE)
  if (isInstallMethod(marked) && MARKED_INSTALL_METHODS.has(marked)) return marked

  // macOS quarantines what a browser or Homebrew downloads and names the
  // downloader: `flags;timestamp;agent;uuid`. curl leaves no quarantine.
  const quarantine = attributeValue(evidence.bundleAttributes, QUARANTINE_ATTRIBUTE)
  if (quarantine !== undefined) {
    const agent = quarantine.split(';')[2] ?? ''
    return /homebrew/i.test(agent) ? 'homebrew' : 'website'
  }

  // `brew install --no-quarantine` leaves only the Caskroom folder.
  if (evidence.hasHomebrewCaskroom) return 'homebrew'
  // An auto-update replaced the bundle, or an older install.sh put it there.
  return 'unknown'
}
