import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  values: vi.fn(),
  set: vi.fn(),
}))
vi.mock('@/lib/db', () => ({
  db: {
    insert: () => ({ values: mocks.values }),
    update: () => ({ set: mocks.set }),
    select: () => ({ from: () => ({ where: () => ({ orderBy: async () => [mocks.row] }) }) }),
  },
}))

import { createQuoteClient, listQuoteClients, updateQuoteClient } from '@/lib/quotes/store'

const actor = { userId: 'shared-owner', actorUserId: 'staff-login' }
const storedClient = () => ({
  id: 'client-id', clientName: '거래처', clientGroup: '펀타스틱 회원', funtasticId: 'funtastic001',
  businessRegistrationNumber: '0000012345', representativeName: '', contactName: '', contactPhone: '',
  taxInvoiceEmail: '', address: '보존할 주소', recipientName: '', recipientTitle: '', recipientPhone: '',
  deliveryMessage: '', memo: '',
})

describe('shared client source metadata', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.row = storedClient()
    mocks.values.mockImplementation((input: Record<string, unknown>) => ({
      returning: async () => {
        mocks.row = { id: 'created-client', ...input }
        return [mocks.row]
      },
    }))
    mocks.set.mockImplementation((input: Record<string, unknown>) => ({
      where: () => ({ returning: async () => {
        mocks.row = { ...mocks.row, ...input }
        return [mocks.row]
      } }),
    }))
  })

  it('round-trips source group, Funtastic ID, and leading-zero business numbers', async () => {
    const created = await createQuoteClient({ ...actor, client: {
      clientName: '거래처', clientGroup: ' 펀타스틱 회원 ', funtasticId: ' funtastic001 ', businessRegistrationNumber: '0000012345',
    } })
    expect(created).toMatchObject({ clientGroup: '펀타스틱 회원', funtasticId: 'funtastic001', businessRegistrationNumber: '0000012345' })
    expect(await listQuoteClients(actor.userId)).toEqual([created])
    expect(mocks.values.mock.calls[0][0]).toMatchObject({ userId: 'shared-owner', createdByUserId: 'staff-login' })
  })

  it('preserves imported metadata when an older caller omits the new fields', async () => {
    const updated = await updateQuoteClient({ ...actor, id: 'client-id', client: { clientName: '새 거래처명' } })
    expect(mocks.set.mock.calls[0][0]).not.toHaveProperty('clientGroup')
    expect(mocks.set.mock.calls[0][0]).not.toHaveProperty('funtasticId')
    expect(updated).toMatchObject({ clientName: '새 거래처명', clientGroup: '펀타스틱 회원', funtasticId: 'funtastic001' })
  })

  it('updates supplied metadata independently while preserving omitted values', async () => {
    const updated = await updateQuoteClient({ ...actor, id: 'client-id', client: { clientName: '거래처', funtasticId: 'new-id' } })
    expect(updated).toMatchObject({ clientGroup: '펀타스틱 회원', funtasticId: 'new-id' })
    expect(mocks.set.mock.calls[0][0]).not.toHaveProperty('clientGroup')
  })

  it('allows an explicit blank metadata value while giving legacy creations empty defaults', async () => {
    const updated = await updateQuoteClient({ ...actor, id: 'client-id', client: { clientName: '거래처', clientGroup: '', funtasticId: '' } })
    expect(updated).toMatchObject({ clientGroup: '', funtasticId: '' })
    const created = await createQuoteClient({ ...actor, client: { clientName: '기존 형식 신규 거래처' } })
    expect(created).toMatchObject({ clientGroup: '', funtasticId: '' })
  })
})
