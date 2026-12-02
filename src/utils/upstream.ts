/**
 * 上游请求工具：在 fetch 之上补齐 SSRF 防护。
 *
 * 注意：fetch 会根据响应头自动解压（包含 br），改请求头无法关闭，
 * Brotli 解码器本身的修复依赖运行时版本（Node >= 24.22.1）。
 * 这里负责的是“能访问哪里”，以及响应体大小、重定向和超时。
 *
 * Node/Bun 下会使用 http(s).request + 自定义 lookup：在建立连接时校验
 * DNS 的全部解析结果，避免“解析到公网、连接时解析到私网”的 DNS 重绑定。
 * Cloudflare Workers 无法访问私网，仍使用 fetch 并保留字面量 IP 校验。
 */

import type { IncomingMessage } from 'node:http'
import type { LookupFunction } from 'node:net'
import { getRuntimeKey } from 'hono/adapter'

export class UpstreamError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'UpstreamError'
    }
}

export interface UpstreamOptions {
    /** 发给上游的 OneBot access token */
    token?: string
    /** 整条请求链（含重定向与响应体读取）的总超时 */
    timeoutMs?: number
    /** 响应体字节上限 */
    maxBytes?: number
    /** 最多跟随的重定向次数 */
    maxRedirects?: number
    /** 允许的主机白名单，支持 `example.com`、`example.com:8080`、`*.example.com` */
    allowedHosts?: string[]
    /** 是否拒绝回环、私网、链路本地等目标 */
    blockPrivateNetwork?: boolean
}

export interface UpstreamResult {
    status: number
    ok: boolean
    text: string
}

interface UpstreamResponse {
    status: number
    location?: string
    text: string
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308])
const NODE_RUNTIME_KEYS = new Set(['node', 'bun'])

const DEFAULT_TIMEOUT = 60000
const DEFAULT_MAX_BYTES = 1024 * 1024
const DEFAULT_MAX_REDIRECTS = 3

export function parseTarget(input: string): URL {
    let url: URL
    try {
        url = new URL(input)
    } catch {
        throw new UpstreamError('Invalid baseUrl')
    }
    assertSupportedProtocol(url)
    return url
}

export function assertSupportedProtocol(url: URL) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new UpstreamError(`Unsupported protocol: ${url.protocol}`)
    }
}

/**
 * 统一主机名写法：去方括号、转小写、去掉全部尾部点。
 * DNS 中 `example.com.` 与 `example.com` 等价，必须按同一目标处理。
 */
export function normalizeHostname(hostname: string): string {
    let host = hostname.trim().toLowerCase()
    if (host.startsWith('[') && host.endsWith(']')) {
        host = host.slice(1, -1)
    }
    while (host.endsWith('.')) {
        host = host.slice(0, -1)
    }
    return host
}

export function assertAllowedTarget(url: URL, allowedHosts?: string[], blockPrivateNetwork = false) {
    // 每一跳都要校验，避免重定向把请求带到 file:/data: 等协议
    assertSupportedProtocol(url)
    const hostname = normalizeHostname(url.hostname)
    if (!hostname) {
        throw new UpstreamError('Invalid target host')
    }
    if (allowedHosts?.length && !allowedHosts.some((host) => matchAllowedHost(url, host))) {
        throw new UpstreamError(`Target is not allowed: ${url.host}`)
    }
    if (blockPrivateNetwork && isPrivateHostname(hostname)) {
        throw new UpstreamError(`Private network target is not allowed: ${hostname}`)
    }
}

function splitHostPort(value: string): [string, string | undefined] {
    if (value.startsWith('[')) {
        const end = value.indexOf(']')
        if (end === -1) {
            return [value, undefined]
        }
        const host = value.slice(1, end)
        const rest = value.slice(end + 1)
        return [host, rest.startsWith(':') ? rest.slice(1) : undefined]
    }
    const index = value.indexOf(':')
    if (index === -1) {
        return [value, undefined]
    }
    return [value.slice(0, index), value.slice(index + 1)]
}

function effectivePort(url: URL): string {
    return url.port || (url.protocol === 'https:' ? '443' : '80')
}

export function matchAllowedHost(url: URL, pattern: string): boolean {
    const rule = pattern.trim().toLowerCase()
    if (!rule) {
        return false
    }
    const hostname = normalizeHostname(url.hostname)
    if (rule.startsWith('*.')) {
        const [rawSuffix, port] = splitHostPort(rule.slice(2))
        const suffix = normalizeHostname(rawSuffix)
        if (!suffix) {
            return false
        }
        // 同时匹配子域与主域
        const matched = hostname === suffix || hostname.endsWith(`.${suffix}`)
        return matched && (port === undefined || port === effectivePort(url))
    }
    const [rawHost, port] = splitHostPort(rule)
    const host = normalizeHostname(rawHost)
    return Boolean(host) && hostname === host && (port === undefined || port === effectivePort(url))
}

function parseIPv4(address: string): number[] | null {
    const parts = address.split('.')
    if (parts.length !== 4) {
        return null
    }
    const nums = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN))
    if (nums.some((num) => !Number.isInteger(num) || num < 0 || num > 255)) {
        return null
    }
    return nums
}

export function isPrivateIPv4(address: string): boolean {
    const ip = parseIPv4(address)
    if (!ip) {
        return false
    }
    const [a, b, c] = ip
    return a === 0
        || a === 10
        || a === 127
        || (a === 100 && b >= 64 && b <= 127) // 100.64.0.0/10 CGNAT
        || (a === 169 && b === 254) // 169.254.0.0/16 链路本地/云元数据
        || (a === 172 && b >= 16 && b <= 31) // 172.16.0.0/12
        || (a === 192 && b === 0 && (c === 0 || c === 2)) // 192.0.0.0/24, 192.0.2.0/24
        || (a === 192 && b === 168) // 192.168.0.0/16
        || (a === 192 && b === 88 && c === 99) // 192.88.99.0/24
        || (a === 198 && (b === 18 || b === 19)) // 198.18.0.0/15
        || (a === 198 && b === 51 && c === 100) // 198.51.100.0/24
        || (a === 203 && b === 0 && c === 113) // 203.0.113.0/24
        || a >= 224 // 组播、保留与广播
}

/**
 * 解析 IPv6 为 8 个 16 位分组，支持 `::` 压缩、IPv4 嵌入与 zone id。
 * 非法格式返回 null。
 */
export function parseIPv6(address: string): number[] | null {
    let input = address.trim().toLowerCase()
    if (input.startsWith('[') && input.endsWith(']')) {
        input = input.slice(1, -1)
    }
    const zoneIndex = input.indexOf('%')
    if (zoneIndex !== -1) {
        input = input.slice(0, zoneIndex)
    }
    if (!input.includes(':')) {
        return null
    }
    const halves = input.split('::')
    if (halves.length > 2) {
        return null
    }
    const parseGroups = (groups: string[]): number[] | null => {
        const nums: number[] = []
        for (let i = 0; i < groups.length; i += 1) {
            const group = groups[i]
            if (group.includes('.')) {
                // 嵌入的 IPv4 只能出现在最后一段
                if (i !== groups.length - 1) {
                    return null
                }
                const ipv4 = parseIPv4(group)
                if (!ipv4) {
                    return null
                }
                nums.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3])
                continue
            }
            if (!/^[0-9a-f]{1,4}$/.test(group)) {
                return null
            }
            nums.push(parseInt(group, 16))
        }
        return nums
    }
    const head = parseGroups(halves[0] ? halves[0].split(':') : [])
    const tail = parseGroups(halves.length === 2 && halves[1] ? halves[1].split(':') : [])
    if (!head || !tail) {
        return null
    }
    const total = head.length + tail.length
    if (halves.length === 2) {
        if (total > 7) {
            return null
        }
        return [...head, ...new Array(8 - total).fill(0), ...tail]
    }
    return head.length === 8 ? head : null
}

function ipv4FromWords(high: number, low: number): string {
    return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

export function isPrivateIPv6(address: string): boolean {
    const ip = parseIPv6(address)
    if (!ip) {
        return false
    }
    const [a, b, c, d, e, f, g, h] = ip
    const allZeroPrefix = a === 0 && b === 0 && c === 0 && d === 0 && e === 0

    if (ip.every((group) => group === 0)) {
        return true // ::
    }
    if (allZeroPrefix && f === 0 && g === 0 && h === 1) {
        return true // ::1
    }
    if (allZeroPrefix && f === 0xffff) {
        return isPrivateIPv4(ipv4FromWords(g, h)) // ::ffff:0:0/96
    }
    if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0xffff) {
        return isPrivateIPv4(ipv4FromWords(g, h)) // ::ffff:0:0:0/96 IPv4-translated
    }
    if (allZeroPrefix && f === 0) {
        return isPrivateIPv4(ipv4FromWords(g, h)) // ::/96 IPv4-compatible
    }
    if (a === 0x2002) {
        return isPrivateIPv4(ipv4FromWords(b, c)) // 2002::/16 6to4
    }
    if (a === 0x2001 && b === 0) {
        return true // 2001:0::/32 Teredo
    }
    if (a === 0x64 && b === 0xff9b) {
        if (c === 1) {
            return true // 64:ff9b:1::/48 本地 NAT64
        }
        if (c === 0 && d === 0 && e === 0 && f === 0) {
            return isPrivateIPv4(ipv4FromWords(g, h)) // 64:ff9b::/96 NAT64
        }
    }
    if ((a & 0xfe00) === 0xfc00) {
        return true // fc00::/7 ULA
    }
    if ((a & 0xffc0) === 0xfe80) {
        return true // fe80::/10 链路本地
    }
    if ((a & 0xffc0) === 0xfec0) {
        return true // fec0::/10 站点本地（废弃）
    }
    if ((a & 0xff00) === 0xff00) {
        return true // ff00::/8 组播
    }
    if (a === 0x2001 && b === 0xdb8) {
        return true // 2001:db8::/32 文档
    }
    if (a === 0x2001 && b === 2) {
        return true // 2001:2::/48 基准测试
    }
    if (a === 0x2001 && (b & 0xfff0) === 0x10) {
        return true // 2001:10::/28 ORCHID
    }
    if (a === 0x2001 && (b & 0xfff0) === 0x20) {
        return true // 2001:20::/28 ORCHIDv2
    }
    if (a === 0x100 && b === 0 && c === 0 && d === 0) {
        return true // 100::/64 仅丢弃
    }
    if (a === 0x3ffe) {
        return true // 3ffe::/16 6bone（废弃）
    }
    return false
}

/** 仅对 IP 字面量或 DNS 解析结果做判定；域名返回 false。 */
export function isPrivateAddress(address: string): boolean {
    const host = normalizeHostname(address)
    if (!host) {
        return true
    }
    if (parseIPv4(host)) {
        return isPrivateIPv4(host)
    }
    if (host.includes(':')) {
        return isPrivateIPv6(host)
    }
    return false
}

export function isPrivateHostname(hostname: string): boolean {
    let host = normalizeHostname(hostname)
    if (!host) {
        return true
    }
    if (host === 'localhost' || host.endsWith('.localhost')) {
        return true
    }
    if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
        return true
    }
    // IPv6 zone id（如 fe80::1%eth0）不影响地址本身
    const zoneIndex = host.indexOf('%')
    if (zoneIndex !== -1) {
        host = host.slice(0, zoneIndex)
    }
    if (parseIPv4(host)) {
        return isPrivateIPv4(host)
    }
    if (host.includes(':')) {
        return isPrivateIPv6(host)
    }
    // 域名不做解析，DNS 解析结果在连接层校验
    return false
}

function isNodeLikeRuntime(): boolean {
    try {
        return NODE_RUNTIME_KEYS.has(getRuntimeKey())
    } catch {
        return false
    }
}

/** 校验 DNS 的全部解析结果，任一地址为私网即拒绝。 */
export function assertResolvedAddresses(hostname: string, addresses: Array<{ address: string, family: number }>): void {
    const blocked = addresses.find((item) => isPrivateAddress(item.address))
    if (blocked) {
        throw new UpstreamError(`Private network target is not allowed: ${hostname} (${blocked.address})`)
    }
}

/**
 * 自定义 DNS lookup：解析出全部地址后逐个校验，只允许公网地址。
 * 该校验发生在 net.connect 取地址时，避免“先解析再连接”被 DNS 重绑定利用。
 */
function createSecureLookup(): LookupFunction {
    return (hostname, lookupOptions, callback) => {
        void import('node:dns').then(({ lookup }) => {
            lookup(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
                if (error) {
                    callback(error, '')
                    return
                }
                const list = addresses as Array<{ address: string, family: number }>
                try {
                    assertResolvedAddresses(hostname, list)
                } catch (lookupError) {
                    callback(lookupError as Error, '')
                    return
                }
                if (lookupOptions.all) {
                    callback(null, list)
                    return
                }
                const first = list[0]
                if (!first) {
                    callback(new UpstreamError(`Host did not resolve: ${hostname}`), '')
                    return
                }
                callback(null, first.address, first.family)
            })
        }, (error) => {
            callback(error instanceof Error ? error : new Error(String(error)), '')
        })
    }
}

function readNodeBody(response: IncomingMessage, maxBytes: number): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = []
        let total = 0
        response.on('data', (chunk: Buffer) => {
            total += chunk.byteLength
            if (total > maxBytes) {
                response.destroy()
                reject(new UpstreamError(`Upstream response exceeds ${maxBytes} bytes`))
                return
            }
            chunks.push(chunk)
        })
        response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        response.on('error', reject)
    })
}

async function nodeRequest(
    target: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
    maxBytes: number,
    validateDns: boolean,
): Promise<UpstreamResponse> {
    const isHttps = target.protocol === 'https:'
    const transport: typeof import('node:http') = isHttps
        ? (await import('node:https')) as unknown as typeof import('node:http')
        : await import('node:http')
    const lookup = validateDns ? createSecureLookup() : undefined

    return new Promise<UpstreamResponse>((resolve, reject) => {
        const request = transport.request(target, {
            method: 'GET',
            headers,
            signal,
            agent: false,
            ...(lookup ? { lookup } : {}),
        }, (response) => {
            const status = response.statusCode ?? 0
            if (REDIRECT_STATUS.has(status)) {
                // 只需要 Location；先 settle，再关闭连接，避免上游用超大 3xx body 消耗带宽
                const location = response.headers.location
                resolve({ status, location, text: '' })
                response.on('error', () => undefined)
                response.destroy()
                return
            }
            const encoding = String(response.headers['content-encoding'] || '').toLowerCase()
            if (encoding && encoding !== 'identity') {
                response.destroy()
                reject(new UpstreamError(`Upstream returned unsupported content-encoding: ${encoding}`))
                return
            }
            readNodeBody(response, maxBytes).then((text) => resolve({ status, text }), reject)
        })
        request.on('error', reject)
        request.end()
    })
}

async function fetchRequest(
    target: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
    maxBytes: number,
): Promise<UpstreamResponse> {
    const response = await fetch(target, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal,
    })
    if (REDIRECT_STATUS.has(response.status)) {
        const location = response.headers.get('location') ?? undefined
        await response.body?.cancel().catch(() => undefined)
        return { status: response.status, location, text: '' }
    }
    const text = await readBody(response, maxBytes)
    return { status: response.status, text }
}

export async function requestUpstream(target: URL, options: UpstreamOptions = {}): Promise<UpstreamResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS
    const useNodeTransport = isNodeLikeRuntime()

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let current = new URL(target.toString())
    let sendToken = Boolean(options.token)
    let redirects = 0

    try {
        for (;;) {
            assertAllowedTarget(current, options.allowedHosts, options.blockPrivateNetwork)

            const headers: Record<string, string> = {
                Accept: 'application/json',
                'Accept-Encoding': 'identity',
                ...(sendToken && options.token ? { Authorization: `Bearer ${options.token}` } : {}),
            }

            let response: UpstreamResponse
            try {
                response = useNodeTransport
                    ? await nodeRequest(current, headers, controller.signal, maxBytes, Boolean(options.blockPrivateNetwork))
                    : await fetchRequest(current, headers, controller.signal, maxBytes)
            } catch (error) {
                if (controller.signal.aborted) {
                    throw new UpstreamError('Upstream request timed out')
                }
                if (error instanceof UpstreamError) {
                    throw error
                }
                throw new UpstreamError(`Request failed: ${(error as Error).message}`)
            }

            if (REDIRECT_STATUS.has(response.status)) {
                const location = response.location
                if (!location) {
                    throw new UpstreamError(`Upstream returned ${response.status} without Location`)
                }
                if (redirects >= maxRedirects) {
                    throw new UpstreamError('Too many redirects')
                }
                redirects += 1
                const next = new URL(location, current)
                if (next.host !== current.host) {
                    // 与 fetch 行为保持一致：跨主机重定向不转发凭据
                    sendToken = false
                }
                current = next
                continue
            }

            return { status: response.status, ok: response.status >= 200 && response.status < 300, text: response.text }
        }
    } finally {
        clearTimeout(timer)
    }
}

async function readBody(response: Response, maxBytes: number): Promise<string> {
    if (!response.body) {
        return ''
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
        for (;;) {
            const { done, value } = await reader.read()
            if (done) {
                break
            }
            total += value.byteLength
            if (total > maxBytes) {
                await reader.cancel().catch(() => undefined)
                throw new UpstreamError(`Upstream response exceeds ${maxBytes} bytes`)
            }
            chunks.push(value)
        }
    } finally {
        reader.releaseLock()
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
        merged.set(chunk, offset)
        offset += chunk.byteLength
    }
    return new TextDecoder().decode(merged)
}
