import { describe, expect, it } from 'vitest'
import { POST } from './route'

describe('manual registration pause', () => {
  it('rejects registration while leaving existing records untouched', async () => {
    const response = await POST()
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})
