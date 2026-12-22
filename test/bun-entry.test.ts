import type { Context } from 'hono'
import { expect, test, vi } from 'vitest'

const serveStaticMock = vi.fn(() => async (...args: [Context, () => Promise<void>]) => {
    await args[1]()
})

vi.mock('@hono/bun', () => ({
    serveStatic: (options: { root: string }) => serveStaticMock(options),
}))

test('Bun 入口使用 @hono/bun 的 serveStatic 并导出 fetch/port', async () => {
    const previousPort = process.env.PORT
    process.env.PORT = '3000'
    try {
        const { default: entry } = await import('../src/bun')
        expect(typeof entry.fetch).toBe('function')
        expect(entry.port).toBe(3000)
        expect(serveStaticMock).toHaveBeenCalledWith({ root: './public' })

        const res = await entry.fetch(new Request('http://localhost/'))
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ message: 'Hello Hono!' })
    } finally {
        if (previousPort === undefined) {
            delete process.env.PORT
        } else {
            process.env.PORT = previousPort
        }
    }
})
