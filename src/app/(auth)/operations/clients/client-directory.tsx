'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Download, Plus, Save, Search, Trash2 } from 'lucide-react'
import { Dialog } from '@base-ui/react/dialog'
import type { QuoteWorkspaceClient as Client } from '@/lib/quotes/store'
import { CLIENT_PAGE_SIZES, type ClientGroupOption, type ClientStatus, type QuoteClientPage } from '@/lib/quotes/client-pagination'
import styles from '../../purchasing/quotes/quote-workspace.module.css'
import directoryStyles from './client-directory.module.css'

function newClient(): Client {
  return {
    id: '', clientName: '', representativeName: '', contactName: '', contactPhone: '',
    businessRegistrationNumber: '', taxInvoiceEmail: '', address: '', recipientName: '', recipientPhone: '', recipientTitle: '',
    deliveryMessage: '', memo: '', funtasticId: '', clientGroup: '',
  }
}
function normalizeClient(input: Partial<Client> | undefined): Client {
  const base = newClient()
  return {
    ...base,
    ...input,
    id: String(input?.id || ''),
    clientName: String(input?.clientName || ''),
    representativeName: String(input?.representativeName || ''),
    contactName: String(input?.contactName || ''),
    contactPhone: String(input?.contactPhone || ''),
    businessRegistrationNumber: String(input?.businessRegistrationNumber || ''),
    funtasticId: String(input?.funtasticId || ''),
    clientGroup: String(input?.clientGroup || ''),
    taxInvoiceEmail: String(input?.taxInvoiceEmail || ''),
    address: String(input?.address || ''),
    recipientName: String(input?.recipientName || ''),
    recipientPhone: String(input?.recipientPhone || ''),
    recipientTitle: String(input?.recipientTitle || ''),
    deliveryMessage: String(input?.deliveryMessage || ''),
    memo: String(input?.memo || ''),
  }
}
async function clientApi<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || '거래처 정보를 처리하지 못했습니다.')
  return data as T
}
type ClientQuery = { page: number; pageSize: number; search: string; group?: string; status?: ClientStatus }
function queryKey(query: ClientQuery) {
  return JSON.stringify([query.page, query.pageSize, query.search, query.group, query.status])
}

export default function ClientDirectoryPage({ initialPage, initialGroups = [] }: { initialPage: QuoteClientPage; initialGroups?: ClientGroupOption[] }) {
  const [pageData, setPageData] = useState(initialPage)
  const [groups, setGroups] = useState(initialGroups)
  const [query, setQuery] = useState<ClientQuery>({ page: initialPage.page, pageSize: initialPage.pageSize, search: '' })
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const queryRef = useRef(query)
  queryRef.current = query
  const loadedKey = useRef(queryKey(query))
  const request = useRef<{ controller: AbortController; sequence: number } | null>(null)
  const sequence = useRef(0)

  const loadPage = useCallback(async (target: ClientQuery) => {
    request.current?.controller.abort()
    const controller = new AbortController()
    const currentSequence = ++sequence.current
    request.current = { controller, sequence: currentSequence }
    setLoading(true)
    setLoadError(null)
    try {
      const params = new URLSearchParams({ page: String(target.page), pageSize: String(target.pageSize), search: target.search })
      if (target.status) params.set('status', target.status)
      if (target.group !== undefined) params.set('group', target.group)
      const result = await clientApi<QuoteClientPage>(`/api/purchasing/quotes/clients?${params}`, { signal: controller.signal })
      if (controller.signal.aborted || request.current?.sequence !== currentSequence) return
      const resolvedQuery = { ...target, page: result.page }
      loadedKey.current = queryKey(resolvedQuery)
      setPageData(result)
      setQuery((current) => queryKey(current) === queryKey(target) ? resolvedQuery : current)
    } catch (error) {
      if (controller.signal.aborted || request.current?.sequence !== currentSequence) return
      setLoadError(error instanceof Error ? error.message : '거래처 목록을 불러오지 못했습니다.')
    } finally {
      if (request.current?.sequence === currentSequence) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const term = search.trim()
      setQuery((current) => current.search === term ? current : { ...current, search: term, page: 1 })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [search])

  useEffect(() => {
    if (loadedKey.current === queryKey(query)) return
    void loadPage(query)
    return () => request.current?.controller.abort()
  }, [query, loadPage])

  useEffect(() => () => request.current?.controller.abort(), [])

  const refreshGroups = async () => {
    try {
      const result = await clientApi<{ groups: ClientGroupOption[] }>('/api/purchasing/quotes/clients?groups=1', {})
      if (Array.isArray(result.groups)) setGroups(result.groups)
    } catch {
      // A group refresh must not turn a successful client save into a failure.
    }
  }

  const saveClient = async (input: Client): Promise<Client | null> => {
    if (!input.clientName.trim()) {
      setNotice({ text: '거래처명을 입력해주세요.', error: true })
      return null
    }
    const existing = Boolean(input.id)
    if (!existing && input.b2bPin && !/^[0-9]{5}$/.test(input.b2bPin)) {
      setNotice({ text: 'B2B 입금 PIN은 숫자 5자리로 입력해주세요.', error: true })
      return null
    }
    setSaving(true)
    try {
      const url = existing
        ? `/api/purchasing/quotes/clients/${encodeURIComponent(input.id)}`
        : '/api/purchasing/quotes/clients'
      const result = await clientApi<{ client: Client }>(url, {
        method: existing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client: input }),
      })
      const saved = normalizeClient(result.client)
      await Promise.all([loadPage(queryRef.current), refreshGroups()])
      setNotice({ text: existing ? '거래처 정보를 수정했습니다.' : '거래처 정보를 등록했습니다.' })
      return saved
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : '거래처 정보를 저장하지 못했습니다.', error: true })
      return null
    } finally { setSaving(false) }
  }
  const removeClient = async (target: Client): Promise<boolean> => {
    if (!target.id) return false
    setSaving(true)
    try {
      await clientApi(`/api/purchasing/quotes/clients/${encodeURIComponent(target.id)}`, { method: 'DELETE' })
      await Promise.all([loadPage(queryRef.current), refreshGroups()])
      setNotice({ text: '거래처 정보를 삭제했습니다. 기존 영업건과 견적서의 저장된 정보는 유지됩니다.' })
      return true
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : '거래처 정보를 삭제하지 못했습니다.', error: true })
      return false
    } finally { setSaving(false) }
  }
  return <ClientDirectory pageData={pageData} search={search} onSearch={setSearch} loading={loading} loadError={loadError}
      notice={notice} onDismissNotice={() => setNotice(null)}
      groups={groups} group={query.group} onGroupChange={(group) => setQuery((current) => ({ ...current, group, page: 1 }))}
      status={query.status ?? 'all'} onStatusChange={(status) => setQuery((current) => ({ ...current, status, page: 1 }))}
      onRetry={() => void loadPage(queryRef.current)}
      onPageChange={(page) => setQuery((current) => ({ ...current, page }))}
      pageSize={query.pageSize} onPageSizeChange={(pageSize) => setQuery((current) => ({ ...current, pageSize, page: 1 }))}
      saving={saving} onSave={saveClient} onDelete={removeClient} />
}

function ClientDirectory(props: {
  pageData: QuoteClientPage; search: string; onSearch: (value: string) => void
  status: ClientStatus; onStatusChange: (status: ClientStatus) => void
  groups: ClientGroupOption[]; group?: string; onGroupChange: (group: string | undefined) => void
  loading: boolean; loadError: string | null; onRetry: () => void
  notice: { text: string; error?: boolean } | null; onDismissNotice: () => void
  onPageChange: (page: number) => void; pageSize: number; onPageSizeChange: (pageSize: number) => void
  saving: boolean
  onSave: (client: Client) => Promise<Client | null>; onDelete: (client: Client) => Promise<boolean>
}) {
  const [draft, setDraft] = useState<Client | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const editorTrigger = useRef<HTMLButtonElement | null>(null)
  const newClientButton = useRef<HTMLButtonElement>(null)
  const openEditor = (client: Client, trigger: HTMLButtonElement) => {
    editorTrigger.current = trigger
    props.onDismissNotice()
    setDraft(client)
  }
  const { clients: shownClients, total, page, pageSize, totalPages } = props.pageData
  const first = total ? (page - 1) * pageSize + 1 : 0
  const last = total ? first + shownClients.length - 1 : 0
  const groupOptions = props.group !== undefined && !props.groups.some((group) => group.value === props.group)
    ? [...props.groups, { value: props.group, count: 0 }]
    : props.groups
  const exportParams = new URLSearchParams()
  if (props.status !== 'all') exportParams.set('status', props.status)
  if (props.search.trim()) exportParams.set('search', props.search.trim())
  if (props.group !== undefined) exportParams.set('group', props.group)
  const exportUrl = `/api/purchasing/quotes/clients/export${exportParams.size ? `?${exportParams}` : ''}`
  const update = <K extends keyof Client>(field: K, input: Client[K]) => {
    setDraft((current) => current ? { ...current, [field]: input } : current)
  }
  const save = async () => {
    if (!draft) return
    const saved = await props.onSave(draft)
    if (saved) setDraft(saved)
  }
  const remove = async () => {
    if (!draft || !draft.id || !window.confirm(`${draft.clientName || '이 거래처'} 정보를 삭제할까요?\n\n기존 영업건과 견적서에 저장된 정보는 유지됩니다.`)) return
    if (await props.onDelete(draft)) setDraft(null)
  }
  return <Dialog.Root open={Boolean(draft)} onOpenChange={(open) => { if (!open && !props.saving) setDraft(null) }}>
    <main className={`${styles.page} ${directoryStyles.page}`}>
    {!draft && props.notice ? <ClientNotice notice={props.notice} onDismiss={props.onDismissNotice} /> : null}
    <section className={styles.listHead}><div><h1>거래처 정보</h1><p>우리와 거래하는 업체의 기본 정보를 등록하고, 영업건·견적서에서 바로 불러옵니다.</p></div><div className={styles.actions}><a className={`${styles.light} ${directoryStyles.download}`} href={exportUrl} download title="현재 검색·그룹 조건에 맞는 전체 거래처 다운로드"><Download size={15} /> 엑셀 다운로드</a><button type="button" className={styles.primary} ref={newClientButton} onClick={(event) => openEditor(newClient(), event.currentTarget)}><Plus size={15} /> 새 거래처</button></div></section>
    <section className={styles.listCard}>
      <div className={`${styles.filters} ${directoryStyles.filters}`}>
        <div className={directoryStyles.searchFilters}>
          <label className={styles.search}><Search size={16} /><input value={props.search} onChange={(event) => props.onSearch(event.target.value)} aria-label="거래처 검색" placeholder="거래처명, 사업자번호, 펀타스틱ID, PIN 검색" /></label>
          <label className={directoryStyles.groupFilter}>상태 <select value={props.status} onChange={(event) => props.onStatusChange(event.target.value as ClientStatus)}><option value="all">전체</option><option value="active">활성</option><option value="dormant">휴면</option></select></label>
          <label className={directoryStyles.groupFilter}>거래처그룹 <select aria-label="거래처그룹 필터" value={props.group === undefined ? 'all' : JSON.stringify(props.group)} onChange={(event) => props.onGroupChange(event.target.value === 'all' ? undefined : JSON.parse(event.target.value))}><option value="all">전체 그룹</option>{groupOptions.map((group) => <option key={group.value} value={JSON.stringify(group.value)}>{group.value || '그룹 미지정'} ({group.count.toLocaleString('ko-KR')})</option>)}</select></label>
        </div>
        <div className={directoryStyles.listOptions}>
          <span>{total.toLocaleString('ko-KR')}개 거래처</span>
          <label className={directoryStyles.pageSize}>페이지당 <select aria-label="페이지당 거래처 수" value={props.pageSize} onChange={(event) => props.onPageSizeChange(Number(event.target.value))}>{CLIENT_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}개</option>)}</select></label>
        </div>
      </div>
      {props.loadError ? <div role="alert" className={directoryStyles.loadError}><span>{props.loadError}</span><button type="button" className={styles.light} onClick={props.onRetry}>다시 불러오기</button></div> : null}
      <div role="status" aria-live="polite" className={directoryStyles.loadingStatus}>{props.loading ? '거래처 목록을 불러오는 중…' : `${first.toLocaleString('ko-KR')}–${last.toLocaleString('ko-KR')} / ${total.toLocaleString('ko-KR')}개`}</div>
      <div className={styles.scroll} aria-busy={props.loading}><table className={`${styles.table} ${directoryStyles.table}`}><colgroup><col /><col /><col /><col /><col /><col /><col /></colgroup><thead><tr><th>거래처명</th><th>대표자 · 담당자</th><th>연락처</th><th>사업자번호</th><th>세금계산서 이메일</th><th>펀타스틱ID</th><th className={styles.noPrint}>관리</th></tr></thead><tbody>{shownClients.length ? shownClients.map((client) => <tr key={client.id}><td><strong>{client.clientName}</strong>{client.dormant && <small> · 휴면</small>}</td><td>{[client.representativeName, client.contactName].filter(Boolean).join(' · ') || '-'}</td><td>{client.contactPhone || '-'}</td><td>{client.businessRegistrationNumber || '-'}</td><td>{client.taxInvoiceEmail || '-'}</td><td>{client.funtasticId || '-'}{client.b2bPin && <small className="block text-muted-foreground">PIN {client.b2bPin}</small>}</td><td className={styles.noPrint}><div className={styles.rowActions}><button type="button" className={styles.light} onClick={(event) => openEditor(normalizeClient(client), event.currentTarget)}>수정</button></div></td></tr>) : <tr><td colSpan={7} className={styles.empty}>{props.search.trim() ? '일치하는 거래처가 없습니다.' : '등록된 거래처가 없습니다. 새 거래처를 등록해 주세요.'}</td></tr>}</tbody></table></div>
      <nav aria-label="거래처 페이지 이동" className={directoryStyles.pagination}>
        <span>{page.toLocaleString('ko-KR')} / {totalPages.toLocaleString('ko-KR')}페이지</span>
        <div className={directoryStyles.pageButtons}>
          <button type="button" className={styles.light} disabled={props.loading || page <= 1} onClick={() => props.onPageChange(page - 1)}>이전 페이지</button>
          {pageButtons(page, totalPages).map((item, index) => item === null ? <span key={`gap-${index}`} className={directoryStyles.ellipsis}>…</span> : <button key={item} type="button" aria-label={`${item}페이지`} aria-current={item === page ? 'page' : undefined} className={item === page ? styles.primary : styles.light} disabled={props.loading} onClick={() => props.onPageChange(item)}>{item}</button>)}
          <button type="button" className={styles.light} disabled={props.loading || page >= totalPages} onClick={() => props.onPageChange(page + 1)}>다음 페이지</button>
        </div>
      </nav>
    </section>
    <Dialog.Portal>
      {draft ? <>
        <Dialog.Backdrop className={directoryStyles.dialogBackdrop} />
        <Dialog.Popup className={directoryStyles.dialogPopup} initialFocus={nameInput}
          finalFocus={() => editorTrigger.current?.isConnected ? editorTrigger.current : newClientButton.current}>
          <header className={directoryStyles.dialogHeader}>
            <div>
              <Dialog.Title className={directoryStyles.dialogTitle}>{draft.id ? '거래처 정보 수정' : '새 거래처 등록'}</Dialog.Title>
              <Dialog.Description className={directoryStyles.dialogDescription}>여기에서 저장한 정보는 선택할 때만 영업건과 견적서에 복사됩니다.</Dialog.Description>
            </div>
            <div className={styles.actions}>
              <Dialog.Close type="button" className={styles.light} disabled={props.saving}>닫기</Dialog.Close>
              {draft.id ? <button type="button" className={styles.danger} disabled={props.saving} onClick={() => void remove()}><Trash2 size={14} /> 삭제</button> : null}
              <button type="button" className={styles.primary} disabled={props.saving} onClick={() => void save()}><Save size={15} /> {props.saving ? '저장 중' : '저장'}</button>
            </div>
          </header>
          <div className={directoryStyles.dialogBody}>
            {props.notice ? <ClientNotice notice={props.notice} onDismiss={props.onDismissNotice} inDialog /> : null}
            <div className={`${styles.fields} ${directoryStyles.dialogFields}`}><Field label="거래처명"><input ref={nameInput} value={draft.clientName} onChange={(event) => update('clientName', event.target.value)} placeholder="예: 주식회사 펀타" /></Field><Field label="상태"><select value={draft.dormant ? "dormant" : "active"} onChange={(event) => update('dormant', event.target.value === "dormant")}><option value="active">활성</option><option value="dormant">휴면</option></select></Field><Field label="펀타스틱ID"><input value={draft.funtasticId ?? ''} onChange={(event) => update('funtasticId', event.target.value)} /></Field><Field label="B2B 입금 PIN"><input type="text" inputMode="numeric" maxLength={5} value={draft.b2bPin ?? ''} readOnly={Boolean(draft.id)} onChange={(event) => update('b2bPin', event.target.value)} /></Field><Field label="거래처그룹"><input value={draft.clientGroup ?? ''} onChange={(event) => update('clientGroup', event.target.value)} /></Field><Field label="대표자"><input value={draft.representativeName} onChange={(event) => update('representativeName', event.target.value)} /></Field><Field label="담당자"><input value={draft.contactName} onChange={(event) => update('contactName', event.target.value)} /></Field><Field label="담당자 연락처"><input value={draft.contactPhone} onChange={(event) => update('contactPhone', event.target.value)} /></Field><Field label="사업자등록번호"><input value={draft.businessRegistrationNumber} onChange={(event) => update('businessRegistrationNumber', event.target.value)} /></Field><Field label="세금계산서 이메일"><input type="email" value={draft.taxInvoiceEmail} onChange={(event) => update('taxInvoiceEmail', event.target.value)} /></Field><Field label="주소" wide><input value={draft.address} onChange={(event) => update('address', event.target.value)} /></Field><Field label="기본 수령인"><input value={draft.recipientName} onChange={(event) => update('recipientName', event.target.value)} /></Field><Field label="기본 수령인 연락처"><input value={draft.recipientPhone} onChange={(event) => update('recipientPhone', event.target.value)} /></Field><Field label="견적서 수신 표기" wide><input value={draft.recipientTitle} onChange={(event) => update('recipientTitle', event.target.value)} placeholder="예: 대표이사 귀하" /></Field><Field label="기본 배송 메모" wide><textarea rows={2} value={draft.deliveryMessage} onChange={(event) => update('deliveryMessage', event.target.value)} /></Field><Field label="관리 메모" wide><textarea rows={3} value={draft.memo} onChange={(event) => update('memo', event.target.value)} placeholder="거래 조건 등 내부에서만 볼 메모" /></Field></div>
          </div>
        </Dialog.Popup>
      </> : null}
    </Dialog.Portal>
  </main>
  </Dialog.Root>
}


function ClientNotice({ notice, onDismiss, inDialog = false }: { notice: { text: string; error?: boolean }; onDismiss: () => void; inDialog?: boolean }) {
  return <div role="status" className={[inDialog ? directoryStyles.dialogNotice : styles.notice, notice.error ? styles.noticeError : styles.noticeSuccess].join(' ')}>
    <span>{notice.text}</span><button type="button" aria-label="알림 닫기" onClick={onDismiss}>닫기</button>
  </div>
}

function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={wide ? styles.fieldWide : styles.field}><span>{label}</span>{children}</label>
}

function pageButtons(current: number, total: number): Array<number | null> {
  const pages = [...new Set([1, total, current - 2, current - 1, current, current + 1, current + 2])]
    .filter((page) => page >= 1 && page <= total).sort((left, right) => left - right)
  return pages.flatMap((page, index) => index > 0 && page - pages[index - 1] > 1 ? [null, page] : [page])
}
