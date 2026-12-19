import { describe, expect, it } from 'vitest'

import {
  fileFromShellReadCommand,
  isShellSedCommand,
  meaningfulToolLabel,
  searchQueryFromShellCommand,
  shellArgCommand,
  shellArgPath,
  shellCommandKind,
  summarizeShellCommand,
} from '../agent/shell-command-summary'

describe('shell command summary helpers', () => {
  it('keeps sed line-selection commands in the terminal command lane', () => {
    const command = "nl -ba packages/chat-ui/src/agent-items/SharedInterleavedExploreView.tsx | sed -n '1,120p'"

    expect(isShellSedCommand(command)).toBe(true)
    expect(shellCommandKind(command)).toBe('command')
    expect(fileFromShellReadCommand(command)).toBe('')
    expect(summarizeShellCommand(command)).toMatch(/^Running nl -ba .*SharedInterleavedExploreView/)
  })

  it('still treats numbered file reads without sed as reads', () => {
    const command = 'nl -ba packages/chat-ui/src/agent-items/SharedInterleavedExploreView.tsx'

    expect(isShellSedCommand(command)).toBe(false)
    expect(shellCommandKind(command)).toBe('read')
    expect(fileFromShellReadCommand(command)).toBe('packages/chat-ui/src/agent-items/SharedInterleavedExploreView.tsx')
    expect(summarizeShellCommand(command)).toBe('Reading SharedInterleavedExploreView.tsx')
  })

  it.each([
    ['head -n 20 src/app.ts', 'src/app.ts', 'Reading app.ts'],
    ['tail -n +5 logs/server.log', 'logs/server.log', 'Reading server.log'],
    ['head -c 200 notes.md', 'notes.md', 'Reading notes.md'],
    ['head -50 src/app.ts', 'src/app.ts', 'Reading app.ts'],
    ['cat -n 123 other.txt', '123', 'Reading 123'],
    ['cat < src/app.ts', 'src/app.ts', 'Reading app.ts'],
    ['cat <src/app.ts', 'src/app.ts', 'Reading app.ts'],
    ['head --lines=20 src/app.ts', 'src/app.ts', 'Reading app.ts'],
    ['head --lines 20 src/app.ts', 'src/app.ts', 'Reading app.ts'],
    ['cat 2>/dev/null src/app.ts', 'src/app.ts', 'Reading app.ts'],
    ['cat > /tmp/out.txt src/app.ts', 'src/app.ts', 'Reading app.ts'],
    ['cat "docs/my notes.md"', 'docs/my notes.md', 'Reading my notes.md'],
  ])('reads the file, not the count, from %s', (command, file, summary) => {
    expect(shellCommandKind(command)).toBe('read')
    expect(fileFromShellReadCommand(command)).toBe(file)
    expect(summarizeShellCommand(command)).toBe(summary)
  })

  it('does not name a file for heredocs or stdin', () => {
    expect(fileFromShellReadCommand("cat <<'EOF'\nhello\nEOF")).toBe('')
    expect(fileFromShellReadCommand('cat - ')).toBe('')
    expect(summarizeShellCommand("cat <<'EOF'\nhello\nEOF")).toMatch(/^Running cat/)
  })

  it('reads the file name in linear time on long flag runs', () => {
    const command = `head ${'-n '.repeat(20_000)}x`
    const started = performance.now()
    fileFromShellReadCommand(command)
    summarizeShellCommand(command)
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('extracts common command args and path args from tool payloads', () => {
    expect(shellArgCommand({ command: 'pnpm test' })).toBe('pnpm test')
    expect(shellArgCommand({ cmd: 'npm run build' })).toBe('npm run build')
    expect(shellArgPath({ filename: 'src/app.ts' })).toBe('src/app.ts')
    expect(shellArgPath({ target_file: 'src/page.tsx' })).toBe('src/page.tsx')
  })

  it('keeps generic labels out of rendered detail copy', () => {
    expect(meaningfulToolLabel('Running command')).toBe('')
    expect(meaningfulToolLabel('Reading package.json')).toBe('Reading package.json')
  })

  it('extracts search query copy from quoted shell searches', () => {
    expect(shellCommandKind("rg \"context automatically\" packages/chat-ui")).toBe('search')
    expect(searchQueryFromShellCommand("rg \"context automatically\" packages/chat-ui")).toBe('context automatically')
    expect(summarizeShellCommand("rg \"context automatically\" packages/chat-ui")).toBe('Searching for context automatically')
  })

  it.each([
    ['rg needle src', 'needle'],
    ['rg -n "two words" src', 'two words'],
    ["rg -g '*.ts' 'needle' src", 'needle'],
    ["rg 'needle' -g '*.ts' src", 'needle'],
    ['rg --glob=*.ts --context 3 needle src', 'needle'],
    ['rg -nC 3 needle src', 'needle'],
    ['rg -A3 needle src', 'needle'],
    ['rg --regexp=needle src', 'needle'],
    ['grep -e needle file.txt', 'needle'],
    ['grep -eneedle file.txt', 'needle'],
    ['grep -- -needle file.txt', '-needle'],
    ['grep -r needle src', 'needle'],
    ['grep -r "two words" src', 'two words'],
    ['grep -nr needle src', 'needle'],
    ['grep -rn needle src', 'needle'],
    ['egrep -r needle src', 'needle'],
    ['fgrep -r needle src', 'needle'],
    ['git grep -r needle src', 'needle'],
    ['rg -r replacement needle src', 'needle'],
    ['rg -nr replacement needle src', 'needle'],
    ['rg -rreplacement needle src', 'needle'],
    ['rg -nrreplacement needle src', 'needle'],
    ['rg --replace replacement needle src', 'needle'],
    ['rg --replace=replacement needle src', 'needle'],
    ['rg -nC3 needle src', 'needle'],
    ['rg -d 2 needle src', 'needle'],
    ['rg -E latin1 needle src', 'needle'],
    ["rg --type-add 'web:*.html' -t web needle src", 'needle'],
    ['rg --color never needle src', 'needle'],
    ['grep -d skip needle file.txt', 'needle'],
    ['grep -D skip needle file.txt', 'needle'],
    ['grep --directories skip needle file.txt', 'needle'],
    ['grep -T needle file.txt', 'needle'],
    ['grep -rnT needle src', 'needle'],
    ['grep --color needle file.txt', 'needle'],
    ['grep --colour -n needle file.txt', 'needle'],
    ['grep --color=always needle file.txt', 'needle'],
    ['grep -E "a|b" file.txt', 'a|b'],
    ['egrep -T needle file.txt', 'needle'],
    ['grep --binary-files text needle file.txt', 'needle'],
    ['grep -H --label stdin needle', 'needle'],
    ['grep -A1 --group-separator sep needle file.txt', 'needle'],
    ['grep -r --include-dir src needle .', 'needle'],
    ['git grep --max-depth 1 needle', 'needle'],
    ["rg '\\bneedle\\b' src", '\\bneedle\\b'],
    ["rg 'don'\"'\"'t' src", "don't"],
    ['rg "say \\"hello\\"" src', 'say "hello"'],
    ['cd /tmp && rg needle src', 'needle'],
    ['pwd; rg needle src', 'needle'],
    ['printf hello | grep needle', 'needle'],
    ['export MODE=dev\nrg needle src', 'needle'],
    ['MODE=dev rg needle src', 'needle'],
    ['env MODE=dev rg needle src', 'needle'],
    ['command rg needle src', 'needle'],
    ['git grep needle', 'needle'],
    ['git -C /tmp grep needle', 'needle'],
    ["/bin/zsh -lc 'rg \"needle\" src'", 'needle'],
    ['bash -c "rg needle src"', 'needle'],
    [String.raw`/bin/zsh -lc "rg -n \"two words\" src"`, 'two words'],
    ['rg needle $(pwd)/src', 'needle'],
    ['rg $(printf needle) src', ''],
    ['ROOT=$(pwd); rg needle "$ROOT"', 'needle'],
    ['ROOT=`pwd`; rg needle "$ROOT"', 'needle'],
    ['echo `rg needle src`', ''],
    ['rg "" src', ''],
    ["find src -type f -name '*.ts'", '*.ts'],
    ['pgrep -f Electron', 'Electron'],
    ['pgrep -u 501 Electron', 'Electron'],
    ["mdfind -onlyin /tmp 'needle'", 'needle'],
    ['egrep needle file.txt', 'needle'],
    ['corepack pnpm test', ''],
    ['echo "grep needle"', ''],
    ['python3 -c "callback = \'needle\'"', ''],
    ['echo hello # rg needle', ''],
    ["python3 - <<'PY'\nrg needle src\nPY", ''],
    ["python3<<'PY'\nrg needle src\nPY", ''],
    ['rg --files src', ''],
    ['rg -f patterns.txt src', ''],
    ['rg "unfinished', ''],
  ])('extracts only a search argument: %s', (command, query) => {
    expect(searchQueryFromShellCommand(command)).toBe(query)
  })

  it('preserves the existing unquoted shared summary and command grouping', () => {
    expect(summarizeShellCommand('rg needle src')).toBe('Searching files')
    expect(shellCommandKind('cd /tmp && rg needle src')).toBe('command')
    expect(shellCommandKind('pgrep -f Electron')).toBe('command')
  })

  it('falls back for oversized or excessively nested command labels', () => {
    expect(searchQueryFromShellCommand(`rg ${'x'.repeat(65 * 1024)}`)).toBe('')
    expect(searchQueryFromShellCommand(`rg needle ${'file '.repeat(2100)}`)).toBe('')
    expect(searchQueryFromShellCommand(`${'true;'.repeat(130)}rg needle src`)).toBe('')
    let wrapped = 'rg needle src'
    for (let depth = 0; depth < 3; depth++) wrapped = `sh -c ${JSON.stringify(wrapped)}`
    expect(searchQueryFromShellCommand(wrapped)).toBe('needle')
    expect(searchQueryFromShellCommand(`sh -c ${JSON.stringify(wrapped)}`)).toBe('')
  })
})
