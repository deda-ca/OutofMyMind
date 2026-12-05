import net from 'node:net';

// Addresses on this machine or its network (docs/web.md, Reading a page): what the Web and the browser refuse to reach
// for the model, so a page (or the model, talked into it by a page) can't reach Jarvis's own server, the router or the
// engines on 127.0.0.1.

const PRIVATE = new net.BlockList();
for (const [address, prefix] of [
    ['0.0.0.0', 8], // "this network"
    ['10.0.0.0', 8],
    ['100.64.0.0', 10], // carrier-grade NAT, Tailscale
    ['127.0.0.0', 8],
    ['169.254.0.0', 16], // link-local, cloud metadata
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['224.0.0.0', 4], // multicast
    ['240.0.0.0', 4] // reserved, broadcast
] as const)
    PRIVATE.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
    ['::', 128],
    ['::1', 128],
    ['fc00::', 7], // unique local
    ['fe80::', 10], // link-local
    ['ff00::', 8] // multicast
] as const)
    PRIVATE.addSubnet(address, prefix, 'ipv6');

/** Loopback, private, link-local and other non-public addresses (IPv4-mapped IPv6 too). Not an IP address: true. */
export function isPrivateAddress(ip: string): boolean {
    const family = net.isIP(ip);
    if (family === 4) return PRIVATE.check(ip, 'ipv4');
    if (family === 6) {
        // ::ffff:a.b.c.d is an IPv4 address.
        const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
        return mapped ? PRIVATE.check(mapped, 'ipv4') : PRIVATE.check(ip, 'ipv6');
    }
    return true;
}

/** A host name that is local by its name alone. */
export function isLocalName(host: string): boolean {
    return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan') || host.endsWith('.home.arpa') || !host.includes('.');
}
