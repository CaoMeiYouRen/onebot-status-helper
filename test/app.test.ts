import { createServer, type Server } from 'node:http'
import { expect, test } from 'vitest'
import app from '../src/app'

async function withEnv(values: Record<string, string>, fn: () => Promise<void>) {
    const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
    Object.assign(process.env, values)
    try {
        await fn()
    } finally {
        for (const key of Object.keys(values)) {
            if (previous[key] === undefined) {
                delete process.env[key]
            } else {
                process.env[key] = previous[key]
            }
        }
    }
}

test('GET /', async () => {
    const res = await app.request('/')
    expect(await res.json()).toEqual({ message: 'Hello Hono!' })
})

test('GET /status_forward 非法 baseUrl 返回 400', async () => {
    const res = await app.request('/status_forward?baseUrl=not-a-url&token=t')
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ action: 'error' })
})

test('GET /status_forward 拒绝非 http(s) 协议', async () => {
    const res = await app.request('/status_forward?baseUrl=data:application/json,{}&token=t')
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ action: 'error', message: expect.stringContaining('Unsupported protocol') })
})

test('默认拒绝局域网目标', async () => {
    delete process.env.BLOCK_PRIVATE_NETWORK
    const res = await app.request('/status_forward?baseUrl=http://127.0.0.1:1&token=t')
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ action: 'error', message: expect.stringContaining('Private network') })
})

test('配置 BLOCK_PRIVATE_NETWORK=false 后允许局域网目标', async () => {
    await withEnv({ BLOCK_PRIVATE_NETWORK: 'false' }, async () => {
        const res = await app.request('/status_forward?baseUrl=http://127.0.0.1:1&token=t')
        expect(res.status).toBe(400)
        const body = await res.json() as { message: string }
        expect(body.message).not.toContain('Private network')
    })
})

test('配置 AUTH_TOKEN 后要求 Bearer', async () => {
    await withEnv({ AUTH_TOKEN: 'secret' }, async () => {
        const unauthorized = await app.request(`/status_forward?baseUrl=http://127.0.0.1:1&token=t`)
        expect(unauthorized.status).toBe(401)

        const wrong = await app.request(`/status_forward?baseUrl=http://127.0.0.1:1&token=t`, {
            headers: { Authorization: 'Bearer nope' },
        })
        expect(wrong.status).toBe(401)

        const passed = await app.request(`/status_forward?baseUrl=not-a-url&token=t`, {
            headers: { Authorization: 'Bearer secret' },
        })
        expect(passed.status).toBe(400)
    })
})

test('转发在线状态且不回显原始响应', async () => {
    let server: Server
    const baseUrl = await new Promise<string>((resolve) => {
        server = createServer((req, res) => {
            expect(req.url).toBe('/get_status')
            expect(req.headers.authorization).toBe('Bearer t')
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { online: true }, secret: 'INTERNAL-SECRET' }))
        })
        server.listen(0, '127.0.0.1', () => {
            const address = server.address()
            const port = typeof address === 'object' && address ? address.port : 0
            resolve(`http://127.0.0.1:${port}`)
        })
    })
    try {
        await withEnv({ BLOCK_PRIVATE_NETWORK: 'false' }, async () => {
            const res = await app.request(`/status_forward?baseUrl=${encodeURIComponent(baseUrl)}&token=t`)
            expect(res.status).toBe(200)
            const body = await res.json() as Record<string, unknown>
            expect(body).toMatchObject({
                action: 'success',
                message: 'Forwarded status: online',
                online: true,
            })
            expect(body).not.toHaveProperty('raw')
            expect(JSON.stringify(body)).not.toContain('INTERNAL-SECRET')
        })
    } finally {
        server.close()
    }
})

test('上游非 2xx 时不回显响应体', async () => {
    let server: Server
    const baseUrl = await new Promise<string>((resolve) => {
        server = createServer((_req, res) => {
            res.writeHead(500, { 'content-type': 'text/plain' })
            res.end('INTERNAL-SECRET-500')
        })
        server.listen(0, '127.0.0.1', () => {
            const address = server.address()
            const port = typeof address === 'object' && address ? address.port : 0
            resolve(`http://127.0.0.1:${port}`)
        })
    })
    try {
        await withEnv({ BLOCK_PRIVATE_NETWORK: 'false' }, async () => {
            const res = await app.request(`/status_forward?baseUrl=${encodeURIComponent(baseUrl)}&token=t`)
            expect(res.status).toBe(400)
            const body = await res.json() as Record<string, unknown>
            expect(body).toMatchObject({ action: 'error', message: 'Upstream request failed', status: 500 })
            expect(JSON.stringify(body)).not.toContain('INTERNAL-SECRET')
        })
    } finally {
        server.close()
    }
})

test('上游业务错误时不回显 message', async () => {
    let server: Server
    const baseUrl = await new Promise<string>((resolve) => {
        server = createServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ status: 'failed', retcode: 100, message: 'INTERNAL-SECRET-MESSAGE' }))
        })
        server.listen(0, '127.0.0.1', () => {
            const address = server.address()
            const port = typeof address === 'object' && address ? address.port : 0
            resolve(`http://127.0.0.1:${port}`)
        })
    })
    try {
        await withEnv({ BLOCK_PRIVATE_NETWORK: 'false' }, async () => {
            const res = await app.request(`/status_forward?baseUrl=${encodeURIComponent(baseUrl)}&token=t`)
            expect(res.status).toBe(400)
            const body = await res.json() as Record<string, unknown>
            expect(body).toMatchObject({ action: 'error', message: 'Upstream returned an error', retcode: 100 })
            expect(JSON.stringify(body)).not.toContain('INTERNAL-SECRET')
        })
    } finally {
        server.close()
    }
})
