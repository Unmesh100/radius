export type CertificateConnectTarget = {
  host: string
  port: number
  servername?: string
}

/** Parse the certificate-inspection target, unwrapping IPv6 literals for `tls.connect`. */
export function certificateConnectTarget(url: string): CertificateConnectTarget {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('invalid-url')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'wss:') {
    throw new Error('not-https')
  }
  const host = parsed.hostname.replace(/^\[|\]$/gu, '')
  const port = parsed.port ? Number(parsed.port) : 443
  if (!host || !Number.isFinite(port)) {
    throw new Error('invalid-host-port')
  }
  const isIpLiteral = host.includes(':') || /^\d+(?:\.\d+){3}$/u.test(host)
  return { host, port, ...(isIpLiteral ? {} : { servername: host }) }
}
