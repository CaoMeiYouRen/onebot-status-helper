import { Hono } from 'hono'
import { env } from 'hono/adapter'
import { Bindings } from '../types'
import logger from '@/middlewares/logger'
import { parseTarget, requestUpstream, UpstreamError } from '@/utils/upstream'
import { parseBoolean, parseList, parseNonNegativeInt, parsePositiveInt } from '@/utils/parse'

const app = new Hono<{ Bindings: Bindings }>()

type RequestData = {
    baseUrl: string
    token: string
}

const DEFAULT_TIMEOUT = 60000
const DEFAULT_MAX_BYTES = 1024 * 1024
const DEFAULT_MAX_REDIRECTS = 3

function safeEqual(a: string, b: string): boolean {
    const encoder = new TextEncoder()
    const left = encoder.encode(a)
    const right = encoder.encode(b)
    if (left.length !== right.length) {
        return false
    }
    let diff = 0
    for (let i = 0; i < left.length; i += 1) {
        diff |= left[i] ^ right[i]
    }
    return diff === 0
}

function isAuthorized(header: string | undefined, expected: string): boolean {
    const prefix = 'Bearer '
    if (!header?.startsWith(prefix)) {
        return false
    }
    return safeEqual(header.slice(prefix.length), expected)
}

app.on(['GET', 'POST'], '/status_forward', async (c) => {
    const config = env(c)

    // 可选鉴权：配置 AUTH_TOKEN 后，调用方必须携带 Authorization: Bearer <token>
    if (config.AUTH_TOKEN && !isAuthorized(c.req.header('authorization'), config.AUTH_TOKEN)) {
        return c.json({ action: 'error', message: 'Unauthorized' }, 401)
    }

    let data: RequestData = {} as RequestData
    if (c.req.method === 'GET') {
        data.baseUrl = c.req.query('baseUrl') ?? ''
        data.token = c.req.query('token') ?? ''
    } else if (c.req.method === 'POST') {
        try {
            data = await c.req.json() as RequestData
        } catch {
            return c.json({ action: 'error', message: 'Invalid JSON body' }, 400)
        }
    }
    const { baseUrl, token } = data || {} as RequestData
    if (!baseUrl || !token) {
        return c.json({ action: 'error', message: 'Missing baseUrl or token' })
    }
    try {
        const url = parseTarget(baseUrl)
        url.pathname = '/get_status'
        url.search = ''
        url.hash = ''

        const upstream = await requestUpstream(url, {
            token,
            timeoutMs: parsePositiveInt(config.TIMEOUT, DEFAULT_TIMEOUT),
            maxBytes: parsePositiveInt(config.MAX_UPSTREAM_BYTES, DEFAULT_MAX_BYTES),
            maxRedirects: parseNonNegativeInt(config.MAX_REDIRECTS, DEFAULT_MAX_REDIRECTS),
            allowedHosts: parseList(config.ALLOWED_HOSTS),
            // 默认阻断回环/私网/链路本地地址，只有显式配置 false 才允许访问局域网 Bot
            blockPrivateNetwork: parseBoolean(config.BLOCK_PRIVATE_NETWORK, true),
        })

        if (upstream.ok) {
            let respData: { status?: string, retcode?: number, data?: { online?: boolean } } | null
            try {
                respData = JSON.parse(upstream.text)
            } catch {
                return c.json({ action: 'error', message: 'Upstream returned invalid JSON' }, 400)
            }
            if (!respData || typeof respData !== 'object') {
                return c.json({ action: 'error', message: 'Upstream returned invalid JSON' }, 400)
            }
            if (respData.status === 'ok' && respData.retcode === 0) {
                const online = Boolean(respData.data?.online)
                logger.info(`Forwarded status: ${online ? 'online' : 'offline'}`)
                return c.json({
                    action: 'success',
                    message: `Forwarded status: ${online ? 'online' : 'offline'}`,
                    online,
                }, online ? 200 : 400)
            }
            // 不回显上游 message，避免泄露内网服务信息
            logger.warn(`Upstream returned error, retcode: ${respData.retcode ?? 'unknown'}`)
            return c.json({
                action: 'error',
                message: 'Upstream returned an error',
                retcode: typeof respData.retcode === 'number' ? respData.retcode : undefined,
            }, 400)
        }
        // 只记录状态码，响应体可能包含内网信息，不写日志也不回传
        logger.error(`Upstream request failed with status ${upstream.status}`)
        return c.json({ action: 'error', message: 'Upstream request failed', status: upstream.status }, 400)

    } catch (error) {
        if (error instanceof UpstreamError) {
            logger.error(`Upstream request rejected: ${error.message}`)
            return c.json({ action: 'error', message: error.message }, 400)
        }
        logger.error(error)
        return c.json({ action: 'error', message: 'Request failed' }, 400)
    }
})

export default app
