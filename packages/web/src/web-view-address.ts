/** Which addresses a web view may open from OpenPeach's page, which runs on the same computer as the server behind it. */

/** The names and addresses of this computer (RFC 6761 section 6.3, RFC 1122 section 3.2.1.3, RFC 4291 section 2.5). */
export function isThisComputer(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$|\.$/g, '');
  return name === 'localhost' || name.endsWith('.localhost') || /^127\./.test(name) || name === '0.0.0.0' || /^::(?:1|ffff:(?:7f[0-9a-f]{2}:[0-9a-f]+|0:0))?$/.test(name);
}

const portOf = ({ port, protocol }: Pick<URL, 'port' | 'protocol'>): string => port || (protocol === 'https:' ? '443' : '80');

/** True for OpenPeach's own server, whatever name of this computer the address has. */
export function isOwnServer(url: URL, page: Pick<URL, 'hostname' | 'port' | 'protocol'>): boolean {
  return portOf(url) === portOf(page) && (isThisComputer(url.hostname) || url.hostname === page.hostname);
}
