function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets = parts.map((part) => Number(part));
  if (
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return null;
  }
  return octets;
}

function parseIpv6(host: string): number[] | null {
  let value = host.toLowerCase().split("%")[0];
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    if (lastColon === -1) {
      return null;
    }
    const ipv4 = parseIpv4(value.slice(lastColon + 1));
    if (!ipv4) {
      return null;
    }
    value = `${value.slice(0, lastColon)}:${((ipv4[0] << 8) | ipv4[1]).toString(16)}:${((ipv4[2] << 8) | ipv4[3]).toString(16)}`;
  }

  const halves = value.split("::");
  if (halves.length > 2) {
    return null;
  }
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) {
    return null;
  }
  const groups = [
    ...left,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"),
    ...right,
  ];
  if (
    groups.length !== 8 ||
    groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))
  ) {
    return null;
  }
  return groups.map((group) => Number.parseInt(group, 16));
}

function isPrivateIpv4([a, b, c]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function ipv4FromGroups(high: number, low: number): number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

function isPrivateIpv6(groups: number[]): boolean {
  const [a, b, c, d, e, f, g, h] = groups;
  if (groups.every((group) => group === 0)) {
    return true;
  }
  if (
    a === 0 &&
    b === 0 &&
    c === 0 &&
    d === 0 &&
    e === 0 &&
    f === 0 &&
    g === 0 &&
    h === 1
  ) {
    return true;
  }
  if ((a & 0xfe_00) === 0xfc_00) {
    return true;
  }
  if ((a & 0xff_c0) === 0xfe_80) {
    return true;
  }
  if ((a & 0xff_c0) === 0xfe_c0) {
    return true;
  }
  if ((a & 0xff_00) === 0xff_00) {
    return true;
  }
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0) {
    return isPrivateIpv4(ipv4FromGroups(g, h));
  }
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xff_ff) {
    return isPrivateIpv4(ipv4FromGroups(g, h));
  }
  if (a === 0x64 && b === 0xff_9b && c === 0 && d === 0 && e === 0 && f === 0) {
    return isPrivateIpv4(ipv4FromGroups(g, h));
  }
  if (a === 0x20_02) {
    return isPrivateIpv4(ipv4FromGroups(b, c));
  }
  return false;
}

/** Rejects non-HTTPS URLs (except http://localhost for local Ollama) and
 * literal private, loopback, link-local, multicast and reserved addresses. */
export function getAiBaseUrlError(baseUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    return "Enter a valid AI base URL.";
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname) {
    return "Enter a valid AI base URL.";
  }
  if (url.username || url.password) {
    return "AI base URL must not include credentials.";
  }
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && hostname === "localhost")
  ) {
    return "Use an HTTPS base URL (http://localhost is allowed for a local provider).";
  }
  if (hostname === "localhost") {
    return null;
  }
  const unwrapped = hostname.replace(/^\[|\]$/g, "");
  const ipv4 = parseIpv4(unwrapped);
  const isIpv6 = unwrapped.includes(":");
  if (
    !(ipv4 || isIpv6) &&
    (!hostname.includes(".") ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".localdomain") ||
      hostname.endsWith(".internal") ||
      hostname.endsWith(".home.arpa"))
  ) {
    return "AI base URL must not point to a private or link-local address.";
  }
  if (ipv4 && isPrivateIpv4(ipv4)) {
    return "AI base URL must not point to a private or link-local address.";
  }
  if (isIpv6) {
    const ipv6 = parseIpv6(unwrapped);
    if (!ipv6) {
      return "Enter a valid AI base URL.";
    }
    if (isPrivateIpv6(ipv6)) {
      return "AI base URL must not point to a private or link-local address.";
    }
  }
  return null;
}
