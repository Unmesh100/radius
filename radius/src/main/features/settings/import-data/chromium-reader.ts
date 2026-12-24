import { contentSafeImportMessage } from '@shared/observability/browser-import-flow-telemetry'
import { mergeChromiumBookmarkStores, parseChromiumBookmarks } from './file-parsers'
import { readImportInBackground } from '@main/features/profiles/import/background-import-task'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createDecipheriv, createHash } from 'node:crypto'
import {
  copySqliteSnapshot,
  querySqliteRows,
} from '@main/features/profiles/import/browser-sqlite'
import type { ChromiumImportSource } from '@shared/profiles/import-sources'
import type { ImportedBookmarkNode } from 'electron'
import type { ImportContext } from './context'
import type {
  ImportAddress,
  ImportAddressField,
  ImportBatch,
  ImportCard,
  ImportStore,
} from './models'

type Row = Record<string, unknown>
export function decryptImportValue(hex: unknown, key: Buffer): Buffer {
  const blob = Buffer.from(String(hex || ''), 'hex')
  if (blob.subarray(0, 3).toString() !== 'v10')
    throw new Error('Unsupported browser encryption format.')
  const cipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 32))
  return Buffer.concat([cipher.update(blob.subarray(3)), cipher.final()])
}
const text = (value: unknown) => String(value ?? '').trim()
const fieldTypes: Record<number, ImportAddressField> = {
  7: 'NAME_FULL',
  9: 'EMAIL_ADDRESS',
  14: 'PHONE_HOME_WHOLE_NUMBER',
  33: 'ADDRESS_HOME_CITY',
  34: 'ADDRESS_HOME_STATE',
  35: 'ADDRESS_HOME_ZIP',
  36: 'ADDRESS_HOME_COUNTRY',
  60: 'COMPANY_NAME',
  77: 'ADDRESS_HOME_STREET_ADDRESS',
}
export function addressFromTokens(tokens: Row[]): ImportAddress | null {
  const values = new Map<ImportAddressField, string>()
  for (const token of tokens) {
    const type = fieldTypes[Number(token.type)]
    if (type && text(token.value)) values.set(type, text(token.value))
  }
  const value = (type: number) =>
    text(tokens.find((t) => Number(t.type) === type)?.value)
  if (!values.has('NAME_FULL'))
    values.set('NAME_FULL', [value(3), value(5)].filter(Boolean).join(' '))
  if (!values.has('ADDRESS_HOME_STREET_ADDRESS'))
    values.set(
      'ADDRESS_HOME_STREET_ADDRESS',
      [value(30), value(31), value(83)].filter(Boolean).join('\n'),
    )
  if (!values.get('ADDRESS_HOME_STREET_ADDRESS')) return null
  return {
    fields: [...values]
      .filter(([, value]) => value)
      .map(([type, value]) => ({ type, value })),
  }
}
function addresses(
  query: (sql: string) => Row[],
  tables: Set<string>,
): ImportAddress[] {
  const out: ImportAddress[] = []
  for (const table of ['address_type_tokens', 'local_addresses_type_tokens']) {
    if (!tables.has(table)) continue
    const rows = query(`SELECT guid, type, value FROM ${table}`)
    for (const id of new Set(rows.map((row) => row.guid))) {
      const address = addressFromTokens(rows.filter((row) => row.guid === id))
      if (address) out.push(address)
    }
  }
  if (!tables.has('autofill_profiles')) return out
  const names = tables.has('autofill_profile_names')
    ? query('SELECT * FROM autofill_profile_names')
    : []
  const emails = tables.has('autofill_profile_emails')
    ? query('SELECT * FROM autofill_profile_emails')
    : []
  const phones = tables.has('autofill_profile_phones')
    ? query('SELECT * FROM autofill_profile_phones')
    : []
  for (const row of query('SELECT * FROM autofill_profiles')) {
    const name = names.find((n) => n.guid === row.guid) ?? row
    const tokens = [
      [
        7,
        name.full_name ||
          [name.first_name, name.middle_name, name.last_name]
            .filter(Boolean)
            .join(' '),
      ],
      [60, row.company_name],
      [
        77,
        row.street_address ||
          [row.address_line_1, row.address_line_2].filter(Boolean).join('\n'),
      ],
      [33, row.city],
      [34, row.state],
      [35, row.zipcode],
      [36, row.country_code],
      [9, emails.find((n) => n.guid === row.guid)?.email],
      [14, phones.find((n) => n.guid === row.guid)?.number],
    ].map(([type, value]) => ({ type, value }))
    const address = addressFromTokens(tokens)
    if (address) out.push(address)
  }
  return out
}
export function readChromiumBookmarkStores(profilePath: string): ImportedBookmarkNode[] {
  // A profile can have local bookmarks, account bookmarks, or both; a
  // signed-in profile may keep all of its links in the account file.
  const stores = ['Bookmarks', 'AccountBookmarks']
    .map((name) => join(profilePath, name))
    .filter((path) => existsSync(path))
    .map((path) => parseChromiumBookmarks(readFileSync(path, 'utf8')))
  return mergeChromiumBookmarkStores(stores)
}

export class ChromiumImportReader {
  constructor(
    private source: ChromiumImportSource,
    private profilePath: string,
    private context: Pick<ImportContext, 'key'>,
    private background = false,
  ) {}
  async read(
    kind: ImportStore,
  ): Promise<{ batch: ImportBatch; skipped: number; unsupported?: number }> {
    if (this.background) return readImportInBackground({ kind: 'chromium', source: this.source,
      profilePath: this.profilePath, store: kind }, this.context)
    if (kind === 'bookmarks') {
      return {
        batch: { kind, entries: readChromiumBookmarkStores(this.profilePath) },
        skipped: 0,
      }
    }
    const files =
      kind === 'passwords'
        ? ['Login Data', 'Login Data For Account']
        : kind === 'cookies'
          ? [
              existsSync(join(this.profilePath, 'Network', 'Cookies'))
                ? 'Network/Cookies'
                : 'Cookies',
            ]
          : kind === 'history'
            ? ['History']
            : ['Web Data']
    const entries: ImportBatch['entries'][number][] = []
    let skipped = 0
    // The part of `skipped` that is by design: readable records Radius never stores.
    let unsupported = 0
    const unreadable = new Map<string, number>()
    for (const name of files) {
      const path = join(this.profilePath, name)
      if (!existsSync(path)) continue
      const snapshot = copySqliteSnapshot(path)
      try {
        const query = (sql: string) => querySqliteRows(snapshot.path, sql)
        const tables = new Set(
          query("SELECT name FROM sqlite_master WHERE type='table'").map((r) =>
            text(r.name),
          ),
        )
        if (kind === 'addresses') {
          entries.push(...addresses(query, tables))
          continue
        }
        if (kind === 'history') {
          entries.push(
            ...query(
              'SELECT url,title,visit_count,typed_count,last_visit_time FROM urls WHERE hidden=0 AND visit_count>0',
            )
              .filter((r) => /^https?:\/\//.test(text(r.url)))
              .map((r) => ({
                url: text(r.url),
                title: text(r.title),
                visitCount: Number(r.visit_count),
                typedCount: Number(r.typed_count),
                visitTime: Number(r.last_visit_time) / 1000 - 11644473600000,
              })),
          )
          continue
        }
        let rows: Row[]
        if (kind === 'passwords')
          rows = tables.has('logins')
            ? query(
                'SELECT origin_url,username_value,hex(password_value) AS encrypted FROM logins WHERE blacklisted_by_user=0 AND length(password_value)>0',
              )
            : []
        else if (kind === 'cards')
          rows = tables.has('credit_cards')
            ? query(
                'SELECT name_on_card,expiration_month,expiration_year,hex(card_number_encrypted) AS encrypted' +
                  (query('PRAGMA table_info(credit_cards)').some(
                    (r) => r.name === 'nickname',
                  )
                    ? ',nickname'
                    : '') +
                  ' FROM credit_cards WHERE length(card_number_encrypted)>0',
              )
            : []
        else if (kind === 'cookies') {
          const columns = new Set(
            query('PRAGMA table_info(cookies)').map((row) => text(row.name)),
          )
          const optional = [
            'top_frame_site_key',
            'has_cross_site_ancestor',
            'creation_utc',
            'last_access_utc',
          ].filter((column) => columns.has(column))
          rows = tables.has('cookies')
            ? query(
                'SELECT host_key,name,path,value,hex(encrypted_value) AS encrypted,expires_utc,is_secure,is_httponly,samesite,has_expires' +
                  optional.map((column) => ',' + column).join('') +
                  ' FROM cookies',
              )
            : []
        } else throw new Error(`No Chromium reader for ${kind}.`)
        const key = rows.some((r) => text(r.encrypted))
          ? await this.context.key(this.source)
          : undefined
        const version =
          kind === 'cookies' && tables.has('meta')
            ? Number(
                query("SELECT value FROM meta WHERE key='version'")[0]?.value,
              )
            : 0
        for (const row of rows) {
          let clear: Buffer | undefined
          try {
            if (text(row.encrypted)) {
              if (!key) throw new Error('Missing source key')
              clear = decryptImportValue(row.encrypted, key)
            }
            if ((kind === 'passwords' || kind === 'cards') && !clear)
              throw new Error('Missing source value')
            if (kind === 'passwords') {
              if (!/^https?:\/\//.test(text(row.origin_url))) {
                skipped++
                unsupported++
                continue
              }
              entries.push({
                origin: text(row.origin_url),
                username: String(row.username_value ?? ''),
                password: clear?.toString('utf8') ?? '',
              })
            } else if (kind === 'cards')
              entries.push({
                name: text(row.name_on_card),
                cardNumber: clear?.toString('utf8') ?? '',
                expirationMonth: text(row.expiration_month),
                expirationYear: text(row.expiration_year),
                nickname: text(row.nickname),
              } satisfies ImportCard)
            else {
              let value = clear ?? Buffer.from(String(row.value ?? ''))
              if (clear && version >= 24) {
                if (
                  value.length < 32 ||
                  !value
                    .subarray(0, 32)
                    .equals(
                      createHash('sha256').update(text(row.host_key)).digest(),
                    )
                )
                  throw new Error('Cookie host mismatch')
                value = value.subarray(32)
              }
              const expires = Number(row.expires_utc) / 1e6 - 11644473600
              if (
                row.has_expires &&
                (!Number.isFinite(expires) || expires <= Date.now() / 1000)
              )
                continue
              if (!text(row.host_key) || !text(row.path).startsWith('/')) {
                skipped++
                continue
              }
              const host = text(row.host_key)
              if (
                /(^|\.)google\.[a-z.]+$/.test(host.replace(/^\./, '')) &&
                ['__Host-GAPS', '__Host-1PLSID', '__Host-3PLSID'].includes(
                  text(row.name),
                )
              )
                continue
              const timestamp = (value: unknown) => {
                const seconds = Number(value) / 1e6 - 11644473600
                return Number.isFinite(seconds) && seconds > 0
                  ? Math.min(seconds, Date.now() / 1000)
                  : Date.now() / 1000
              }
              const partitionKey = text(row.top_frame_site_key)
                ? {
                    topLevelSite: text(row.top_frame_site_key),
                    ...(row.has_cross_site_ancestor === undefined
                      ? {}
                      : {
                          hasCrossSiteAncestor: !!row.has_cross_site_ancestor,
                        }),
                  }
                : undefined
              entries.push({
                creationDate: timestamp(row.creation_utc),
                lastAccessDate: timestamp(row.last_access_utc),
                ...(partitionKey ? { partitionKey } : {}),
                url: `${row.is_secure ? 'https' : 'http'}://${text(row.host_key).replace(/^\./, '')}${text(row.path) || '/'}`,
                ...(text(row.host_key).startsWith('.')
                  ? { domain: text(row.host_key) }
                  : {}),
                name: text(row.name),
                value: value.toString('utf8'),
                path: text(row.path) || '/',
                secure: !!row.is_secure,
                httpOnly: !!row.is_httponly,
                sameSite:
                  (
                    {
                      '-1': 'unspecified',
                      0: 'no_restriction',
                      1: 'lax',
                      2: 'strict',
                    } as Record<
                      string,
                      'unspecified' | 'no_restriction' | 'lax' | 'strict'
                    >
                  )[String(row.samesite)] ?? 'unspecified',
                ...(row.has_expires ? { expirationDate: expires } : {}),
              })
            }
          } catch (error) {
            skipped++
            // An error code, or the message with anything it quotes removed.
            const reason = contentSafeImportMessage(String((error as { code?: unknown }).code ?? (error as Error).message ?? 'unknown')).slice(0, 80)
            unreadable.set(reason, (unreadable.get(reason) ?? 0) + 1)
          } finally {
            clear?.fill(0)
          }
        }
      } finally {
        snapshot.cleanup()
      }
    }
    // "N records could not be read" is all the user sees. An old profile whose
    // every record fails (for example after its Safe Storage key was replaced)
    // looks the same as one bad row unless the cause is written down.
    if (unreadable.size) {
      console.warn('[imports] unreadable source records', { kind, sourceBrowser: this.source, ...Object.fromEntries(unreadable) })
    }
    return { batch: { kind, entries } as ImportBatch, skipped, ...(unsupported ? { unsupported } : {}) }
  }
}
