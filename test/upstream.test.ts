import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import {
    assertResolvedAddresses,
    isPrivateAddress,
    isPrivateHostname,
    matchAllowedHost,
    normalizeHostname,
    parseIPv6,
    parseTarget,
    requestUpstream,
    UpstreamError,
} from '../src/utils/upstream'

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server, url: string }> {
    return new Promise((resolve) => {
        const server = createServer(handler)
        server.listen(0, '127.0.0.1', () => {
            const address = server.address()
            const port = typeof address === 'object' && address ? address.port : 0
            resolve({ server, url: `http://127.0.0.1:${port}` })
        })
    })
}

describe('isPrivateHostname', () => {
    test.each([
        '127.0.0.1',
        '127.0.0.1.',
        '10.1.2.3',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '192.0.0.1',
        '198.51.100.1',
        '203.0.113.1',
        '224.0.0.1',
        '255.255.255.255',
        'localhost',
        'localhost.',
        'LOCALHOST.',
        'app.localhost',
        'app.localhost.',
        'printer.local',
        'metadata.internal',
        'router.home.arpa',
        '[::1]',
        '::1',
        '::',
        'fc00::1',
        'fd12:3456::1',
        'fe80::1',
        'fe80::1%eth0',
        'fec0::1',
        'ff02::1',
        '::ffff:127.0.0.1',
        '[::ffff:127.0.0.1]',
        '::ffff:7f00:1',
        '[::ffff:7f00:1]',
        '[0:0:0:0:0:ffff:7f00:1]',
        '::ffff:0:127.0.0.1',
        '[::ffff:0:7f00:1]',
        '::ffff:a9fe:a9fe',
        '::ffff:0a00:1',
        '::2',
        '2002:7f00:1::1',
        '2002:a9fe:a9fe::1',
        '64:ff9b::7f00:1',
        '64:ff9b:1::1',
        '2001:db8::1',
        '2001:2::1',
        '2001:10::1',
        '100::1',
        '3ffe::1',
    ])('阻断 %s', (host) => {
        expect(isPrivateHostname(host)).toBe(true)
    })

    test.each([
        '8.8.8.8',
        '1.1.1.1',
        '172.15.0.1',
        '172.32.0.1',
        '198.51.99.1',
        '203.0.114.1',
        'example.com',
        'onebot.example.com',
        '2001:4860:4860::8888',
        '2606:4700:4700::1111',
        '2002:808:808::1',
        '64:ff9b::808:808',
        '::ffff:8.8.8.8',
        '::ffff:0:8.8.8.8',
    ])('放行 %s', (host) => {
        expect(isPrivateHostname(host)).toBe(false)
    })

    test('URL 规范化后的变形 IP 仍可识别', () => {
        expect(new URL('http://0x7f.1/').hostname).toBe('127.0.0.1')
        expect(isPrivateHostname(new URL('http://0x7f.1/').hostname)).toBe(true)
        expect(isPrivateHostname(new URL('http://2130706433/').hostname)).toBe(true)
        // WHATWG URL 会把 IPv4-mapped IPv6 归一化成十六进制形式
        expect(new URL('http://[::ffff:127.0.0.1]/').hostname).toBe('[::ffff:7f00:1]')
        expect(isPrivateHostname(new URL('http://[::ffff:127.0.0.1]/').hostname)).toBe(true)
    })
})

describe('normalizeHostname', () => {
    test('去方括号、小写、去尾部点', () => {
        expect(normalizeHostname('[::1]')).toBe('::1')
        expect(normalizeHostname('Example.COM.')).toBe('example.com')
        expect(normalizeHostname('localhost...')).toBe('localhost')
        expect(normalizeHostname('')).toBe('')
    })
})

describe('parseIPv6', () => {
    test('合法格式', () => {
        expect(parseIPv6('::')).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
        expect(parseIPv6('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
        expect(parseIPv6('1::')).toEqual([1, 0, 0, 0, 0, 0, 0, 0])
        expect(parseIPv6('1:2:3:4:5:6:7:8')).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
        expect(parseIPv6('[::ffff:127.0.0.1]')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001])
    })

    test('非法格式', () => {
        expect(parseIPv6('1:2:3:4:5:6:7')).toBeNull()
        expect(parseIPv6('1:2:3:4:5:6:7:8:9')).toBeNull()
        expect(parseIPv6('g::1')).toBeNull()
        expect(parseIPv6('1:::2')).toBeNull()
        expect(parseIPv6('192.168.1.1')).toBeNull()
    })
})

describe('isPrivateAddress', () => {
    test('按解析后的 IP 判定', () => {
        expect(isPrivateAddress('127.0.0.1')).toBe(true)
        expect(isPrivateAddress('::ffff:7f00:1')).toBe(true)
        expect(isPrivateAddress('169.254.169.254')).toBe(true)
        expect(isPrivateAddress('2002:a9fe:a9fe::1')).toBe(true)
        expect(isPrivateAddress('8.8.8.8')).toBe(false)
        expect(isPrivateAddress('2606:4700:4700::1111')).toBe(false)
    })
})

describe('assertResolvedAddresses', () => {
    test('全部为公网时放行', () => {
        expect(() => assertResolvedAddresses('example.com', [
            { address: '8.8.8.8', family: 4 },
            { address: '2606:4700:4700::1111', family: 6 },
        ])).not.toThrow()
    })

    test('任一解析结果为私网即拒绝', () => {
        expect(() => assertResolvedAddresses('example.com', [
            { address: '8.8.8.8', family: 4 },
            { address: '127.0.0.1', family: 4 },
        ])).toThrow(/Private network target/)
        expect(() => assertResolvedAddresses('example.com', [
            { address: '::ffff:7f00:1', family: 6 },
        ])).toThrow(/Private network target/)
    })
})

describe('matchAllowedHost', () => {
    const url = new URL('https://bot.example.com:8443/get_status')

    test('精确主机', () => {
        expect(matchAllowedHost(url, 'bot.example.com')).toBe(true)
        expect(matchAllowedHost(url, 'other.example.com')).toBe(false)
    })

    test('通配子域同时覆盖主域', () => {
        expect(matchAllowedHost(url, '*.example.com')).toBe(true)
        expect(matchAllowedHost(new URL('https://example.com/'), '*.example.com')).toBe(true)
        expect(matchAllowedHost(new URL('https://example.com.evil.com/'), '*.example.com')).toBe(false)
    })

    test('带端口规则精确匹配 host', () => {
        expect(matchAllowedHost(url, 'bot.example.com:8443')).toBe(true)
        expect(matchAllowedHost(url, 'bot.example.com:80')).toBe(false)
    })

    test('尾部点与默认端口按等价主机处理', () => {
        expect(matchAllowedHost(new URL('https://example.com./'), 'example.com')).toBe(true)
        expect(matchAllowedHost(new URL('https://example.com/'), 'example.com.')).toBe(true)
        expect(matchAllowedHost(new URL('http://example.com/'), 'example.com:80')).toBe(true)
        expect(matchAllowedHost(new URL('https://example.com/'), 'example.com:443')).toBe(true)
        expect(matchAllowedHost(new URL('https://bot.example.com:8443/'), '*.example.com:8443')).toBe(true)
        expect(matchAllowedHost(new URL('https://bot.example.com:8443/'), '*.example.com:443')).toBe(false)
    })

    test('IPv6 规则', () => {
        expect(matchAllowedHost(new URL('http://[::1]:8080/'), '[::1]:8080')).toBe(true)
        expect(matchAllowedHost(new URL('http://[::1]:8080/'), '[::1]')).toBe(true)
        expect(matchAllowedHost(new URL('http://[::1]:8081/'), '[::1]:8080')).toBe(false)
    })
})

describe('parseTarget', () => {
    test('非法 URL', () => {
        expect(() => parseTarget('not-a-url')).toThrow(UpstreamError)
    })

    test('非 http(s) 协议', () => {
        expect(() => parseTarget('ftp://example.com/')).toThrow(/Unsupported protocol/)
        expect(() => parseTarget('data:application/json,{}')).toThrow(/Unsupported protocol/)
    })

    test('合法地址', () => {
        expect(parseTarget('https://example.com/a').host).toBe('example.com')
    })
})

describe('requestUpstream', () => {
    let okServer: Server
    let okUrl: string
    let redirectServer: Server
    let redirectUrl: string
    let headerServer: Server
    let headerUrl: string
    let slowServer: Server
    let slowUrl: string
    let bigServer: Server
    let bigUrl: string
    let receivedAuth: (string | undefined)[] = []

    beforeAll(async () => {
        ({ server: okServer, url: okUrl } = await listen((_req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { online: true } }))
        }));

        ({ server: headerServer, url: headerUrl } = await listen((req, res) => {
            receivedAuth.push(req.headers.authorization)
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end('{}')
        }));

        ({ server: redirectServer, url: redirectUrl } = await listen((req, res) => {
            if (req.url === '/get_status') {
                // 跨端口（不同 host）跳转，同时检测凭据是否泄漏
                res.writeHead(302, { location: `${headerUrl}/elsewhere` })
                return res.end()
            }
            if (req.url === '/with-body') {
                // 带响应体的 301：客户端应先读取 Location，再安全关闭连接
                res.writeHead(301, { location: `${okUrl}/get_status`, 'content-type': 'text/plain' })
                return res.end('x'.repeat(4096))
            }
            if (req.url === '/loop') {
                res.writeHead(302, { location: '/loop' })
                return res.end()
            }
            if (req.url === '/to-data') {
                res.writeHead(302, { location: 'data:application/json,{}' })
                return res.end()
            }
            res.writeHead(404).end()
        }));

        ({ server: slowServer, url: slowUrl } = await listen((_req, res) => {
            // 永不响应
            res.writeHead(200)
        }));

        ({ server: bigServer, url: bigUrl } = await listen((_req, res) => {
            res.writeHead(200, { 'content-type': 'text/plain' })
            res.end('x'.repeat(4096))
        }))
    })

    afterAll(() => {
        okServer.close()
        redirectServer.close()
        headerServer.close()
        slowServer.close()
        bigServer.close()
    })

    test('正常返回响应体', async () => {
        const result = await requestUpstream(new URL(`${okUrl}/get_status`), { token: 't' })
        expect(result.ok).toBe(true)
        expect(JSON.parse(result.text).data.online).toBe(true)
    })

    test('跟随重定向但拒绝无限循环', async () => {
        await expect(requestUpstream(new URL(`${redirectUrl}/loop`), { maxRedirects: 2 }))
            .rejects.toThrow(/Too many redirects/)
    })

    test('跟随带响应体的 301 重定向', async () => {
        const result = await requestUpstream(new URL(`${redirectUrl}/with-body`))
        expect(result.ok).toBe(true)
        expect(JSON.parse(result.text).data.online).toBe(true)
    })

    test('跨主机重定向不转发凭据', async () => {
        receivedAuth = []
        await requestUpstream(new URL(`${redirectUrl}/get_status`), { token: 'secret' })
        expect(receivedAuth).toEqual([undefined])
    })

    test('重定向到非 http(s) 协议时拒绝', async () => {
        await expect(requestUpstream(new URL(`${redirectUrl}/to-data`), {}))
            .rejects.toThrow(/Unsupported protocol/)
    })

    test('开启后拒绝私网目标', async () => {
        await expect(requestUpstream(new URL(`${okUrl}/get_status`), { blockPrivateNetwork: true }))
            .rejects.toThrow(/Private network target/)
    })

    test('开启后拒绝尾点与 IPv4-mapped IPv6 绕过', async () => {
        const port = new URL(okUrl).port
        await expect(requestUpstream(new URL(`http://localhost.:${port}/get_status`), { blockPrivateNetwork: true }))
            .rejects.toThrow(/Private network target/)
        await expect(requestUpstream(new URL(`http://[::ffff:7f00:1]:${port}/get_status`), { blockPrivateNetwork: true }))
            .rejects.toThrow(/Private network target/)
        await expect(requestUpstream(new URL(`http://[0:0:0:0:0:ffff:127.0.0.1]:${port}/get_status`), { blockPrivateNetwork: true }))
            .rejects.toThrow(/Private network target/)
    })

    test('关闭时允许私网目标（默认行为）', async () => {
        const result = await requestUpstream(new URL(`${okUrl}/get_status`))
        expect(result.ok).toBe(true)
    })

    test('白名单外的主机被拒绝', async () => {
        await expect(requestUpstream(new URL(`${okUrl}/get_status`), { allowedHosts: ['example.com'] }))
            .rejects.toThrow(/not allowed/)
        const result = await requestUpstream(new URL(`${okUrl}/get_status`), { allowedHosts: ['127.0.0.1'] })
        expect(result.ok).toBe(true)
    })

    test('超时中断', async () => {
        await expect(requestUpstream(new URL(`${slowUrl}/get_status`), { timeoutMs: 200 }))
            .rejects.toThrow(/timed out/)
    })

    test('响应体超过上限时中断', async () => {
        await expect(requestUpstream(new URL(`${bigUrl}/get_status`), { maxBytes: 1024 }))
            .rejects.toThrow(/exceeds 1024 bytes/)
    })
})
