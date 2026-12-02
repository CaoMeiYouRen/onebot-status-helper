export function parseBoolean(value: string | number | boolean | null | undefined, fallback = false): boolean {
    if (value === undefined || value === null || value === '') {
        return fallback
    }
    return ['true', '1', 'yes', 'on'].includes(String(value).toLowerCase())
}

export function parsePositiveInt(value: string | number | undefined, fallback: number): number {
    const num = parseInt(String(value ?? ''), 10)
    return Number.isFinite(num) && num > 0 ? num : fallback
}

export function parseNonNegativeInt(value: string | number | undefined, fallback: number): number {
    const num = parseInt(String(value ?? ''), 10)
    return Number.isFinite(num) && num >= 0 ? num : fallback
}

export function parseList(value?: string): string[] {
    return String(value || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
}
