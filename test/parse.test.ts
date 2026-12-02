import { expect, test } from 'vitest'
import { parseBoolean, parseList, parseNonNegativeInt, parsePositiveInt } from '../src/utils/parse'

test('parseBoolean 支持显式值与默认值', () => {
    expect(parseBoolean(undefined, true)).toBe(true)
    expect(parseBoolean(null, true)).toBe(true)
    expect(parseBoolean('', true)).toBe(true)
    expect(parseBoolean('false', true)).toBe(false)
    expect(parseBoolean('true')).toBe(true)
    expect(parseBoolean('1')).toBe(true)
    expect(parseBoolean('YES')).toBe(true)
    expect(parseBoolean('on')).toBe(true)
    expect(parseBoolean(true)).toBe(true)
    expect(parseBoolean(false, true)).toBe(false)
})

test('parsePositiveInt 只接受正整数', () => {
    expect(parsePositiveInt('10', 1)).toBe(10)
    expect(parsePositiveInt('0', 60)).toBe(60)
    expect(parsePositiveInt('-1', 60)).toBe(60)
    expect(parsePositiveInt('abc', 60)).toBe(60)
    expect(parsePositiveInt(undefined, 60)).toBe(60)
})

test('parseNonNegativeInt 接受 0', () => {
    expect(parseNonNegativeInt('0', 1)).toBe(0)
    expect(parseNonNegativeInt('-1', 1)).toBe(1)
    expect(parseNonNegativeInt('10', 1)).toBe(10)
})

test('parseList 去除空白并过滤空项', () => {
    expect(parseList(' a.com, b.com ,, ')).toEqual(['a.com', 'b.com'])
    expect(parseList(undefined)).toEqual([])
})
