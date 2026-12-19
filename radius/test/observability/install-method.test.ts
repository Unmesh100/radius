import assert from 'node:assert/strict'
import test from 'node:test'

import {
  INSTALL_METHOD_ATTRIBUTE,
  isInstallMethod,
  resolveInstallMethod,
} from '../../src/main/lib/install-method-evidence.ts'

const packaged = { isPackaged: true, bundleAttributes: '', hasHomebrewCaskroom: false }

test('a build run from source is a development install, whatever the bundle says', () => {
  assert.equal(resolveInstallMethod({
    isPackaged: false,
    bundleAttributes: `${INSTALL_METHOD_ATTRIBUTE}: install-script\n`,
    hasHomebrewCaskroom: true,
  }), 'development')
})

test('the mark install.sh leaves on the bundle wins over everything else', () => {
  // The listing `xattr -l` prints for a bundle install.sh put in place.
  const bundleAttributes = `com.apple.provenance: \n${INSTALL_METHOD_ATTRIBUTE}: install-script\n`
  assert.equal(resolveInstallMethod({ ...packaged, bundleAttributes }), 'install-script')
  assert.equal(resolveInstallMethod({ ...packaged, bundleAttributes, hasHomebrewCaskroom: true }), 'install-script')
})

test('a mark that names no real installer is ignored', () => {
  for (const value of ['development', 'unknown', 'website', 'sudo rm -rf', '']) {
    assert.equal(resolveInstallMethod({ ...packaged, bundleAttributes: `${INSTALL_METHOD_ATTRIBUTE}: ${value}\n` }), 'unknown')
  }
})

test('quarantine names the downloader: a browser means the website, Homebrew means Homebrew', () => {
  const quarantined = (agent: string) => `com.apple.macl: \ncom.apple.quarantine: 01c1;6760a1b2;${agent};7C1D2E3F-0000-4000-8000-123456789ABC\n`
  assert.equal(resolveInstallMethod({ ...packaged, bundleAttributes: quarantined('Chrome') }), 'website')
  assert.equal(resolveInstallMethod({ ...packaged, bundleAttributes: quarantined('Safari') }), 'website')
  assert.equal(resolveInstallMethod({ ...packaged, bundleAttributes: quarantined('Homebrew Cask') }), 'homebrew')
  // A browser download on a Mac that once had the cask is still a website install.
  assert.equal(resolveInstallMethod({ ...packaged, bundleAttributes: quarantined('Arc'), hasHomebrewCaskroom: true }), 'website')
})

test('without quarantine, a Caskroom folder means Homebrew and nothing at all means unknown', () => {
  assert.equal(resolveInstallMethod({ ...packaged, hasHomebrewCaskroom: true }), 'homebrew')
  // An auto-updated bundle: the attributes of the original install are gone.
  assert.equal(resolveInstallMethod({ ...packaged, bundleAttributes: 'com.apple.macl: \ncom.apple.provenance: \n' }), 'unknown')
})

test('only the known install methods are accepted back from disk', () => {
  assert.equal(isInstallMethod('homebrew'), true)
  assert.equal(isInstallMethod('install-script'), true)
  assert.equal(isInstallMethod('brew'), false)
  assert.equal(isInstallMethod(undefined), false)
})
