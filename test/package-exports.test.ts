import fs from 'node:fs'
import { expect, test } from 'vitest'

test('package.json 仅声明实际存在的 ESM 导出', () => {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(pkg.type).toBe('module')
    expect(pkg.main).toBe('dist/index.mjs')
    expect(pkg.module).toBe('dist/index.mjs')
    expect(pkg.types).toBeUndefined()
    expect(pkg.exports).toEqual({
        '.': {
            import: './dist/index.mjs',
        },
    })
    expect(pkg.exports['.'].require).toBeUndefined()
    expect(pkg.exports['.'].types).toBeUndefined()
})
