'use client'

import { useState } from 'react'
import {
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  FileWarning,
  Save,
  Trash2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  formatKrwFull,
  isManualInvoiceMethod,
  type SettlementCalendarEntryDto,
  type SettlementPlatformRuleDto,
  type SettlementRecordType,
} from '@/lib/analytics/settlement-calendar-types'

const INVOICE_METHOD_OPTIONS = [
  '자동발행',
  '위하고',
  '홈택스',
  '팝빌',
  '자체시스템',
  '텍스빌',
  '정산요청',
]

export function EntryDetailModal({
  entry,
  canEdit,
  saving,
  onClose,
  onQuickToggle,
  onSaveEdit,
  onDelete,
}: {
  entry: SettlementCalendarEntryDto
  canEdit: boolean
  saving: boolean
  onClose: () => void
  onQuickToggle: (
    entry: SettlementCalendarEntryDto,
    patch: Record<string, unknown>,
    successMsg: string,
  ) => Promise<void>
  onSaveEdit: (entryId: string, patch: Record<string, unknown>) => Promise<void>
  onDelete: (entryId: string) => Promise<void>
}) {
  const [payoutDate, setPayoutDate] = useState(entry.payoutDate)
  const [expectedAmount, setExpectedAmount] = useState(String(Math.round(entry.expectedAmount)))
  const [actualAmount, setActualAmount] = useState(
    entry.actualAmount != null ? String(Math.round(entry.actualAmount)) : '',
  )
  const [recordType, setRecordType] = useState<SettlementRecordType>(entry.recordType)
  const [invoiceMethod, setInvoiceMethod] = useState(entry.invoiceMethod)
  const [memo, setMemo] = useState(entry.memo ?? '')

  const isConfirmed = entry.depositStatus === 'confirmed'
  const isInvoiceDone = entry.invoiceStatus === 'issued' || entry.invoiceStatus === 'auto'
  const isAppDone = !entry.requiresApplication || entry.applicationStatus === 'applied'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="정산 일정 상세"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border bg-background shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold">{entry.platformName}</h2>
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  entry.recordType === 'actual'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : entry.recordType === 'projected'
                      ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300'
                      : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'
                }`}
              >
                {entry.recordType === 'actual'
                  ? '확정 실정산'
                  : entry.recordType === 'projected'
                    ? '예상·확인대기'
                    : '수동 등록'}
              </span>
              {entry.needsAction && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                  <FileWarning className="h-3 w-3" />
                  조치 필요
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {entry.payoutDate} · {formatKrwFull(entry.effectiveAmount)}
              {entry.payoutBasis ? ` · 입금기준: ${entry.payoutBasis}` : ''}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="닫기">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="space-y-4 p-5">
          {/* One-click operational action buttons */}
          <div className="rounded-lg border bg-muted/30 p-3">
            <div className="mb-2 text-xs font-medium text-muted-foreground">원클릭 상태 체크</div>
            <div className="flex flex-wrap gap-2">
              {entry.requiresApplication && (
                <Button
                  type="button"
                  size="sm"
                  variant={isAppDone ? 'secondary' : 'outline'}
                  disabled={!canEdit || saving}
                  onClick={() =>
                    onQuickToggle(
                      entry,
                      { applicationStatus: isAppDone ? 'pending' : 'applied' },
                      isAppDone ? '정산신청 대기로 변경했습니다.' : '정산신청 완료로 체크했습니다.',
                    )
                  }
                >
                  <FileCheck2 className="mr-1.5 h-3.5 w-3.5" />
                  {isAppDone ? '정산신청 완료됨' : '정산신청 완료 체크'}
                </Button>
              )}

              <Button
                type="button"
                size="sm"
                variant={isInvoiceDone ? 'secondary' : 'outline'}
                disabled={!canEdit || saving}
                onClick={() =>
                  onQuickToggle(
                    entry,
                    { invoiceStatus: isInvoiceDone ? 'pending' : 'issued' },
                    isInvoiceDone ? '계산서 미발행으로 변경했습니다.' : '계산서 발행완료로 체크했습니다.',
                  )
                }
              >
                <FileCheck2 className="mr-1.5 h-3.5 w-3.5" />
                {entry.invoiceStatus === 'auto'
                  ? '자동발행 (완료)'
                  : entry.invoiceStatus === 'issued'
                    ? `계산서 발행완료 (${entry.invoiceMethod})`
                    : `계산서 발행완료 체크 (${entry.invoiceMethod})`}
              </Button>

              <Button
                type="button"
                size="sm"
                variant={isConfirmed ? 'default' : 'outline'}
                className={
                  isConfirmed
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'border-emerald-300 text-emerald-700 hover:bg-emerald-50'
                }
                disabled={!canEdit || saving}
                onClick={() =>
                  onQuickToggle(
                    entry,
                    {
                      depositStatus: isConfirmed ? 'pending' : 'confirmed',
                      actualAmount: isConfirmed ? entry.actualAmount : entry.actualAmount ?? entry.expectedAmount,
                    },
                    isConfirmed ? '입금 미확인으로 되돌렸습니다.' : '입금확인 완료 처리했습니다.',
                  )
                }
              >
                <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                {isConfirmed ? '입금확인 완료됨' : '입금확인 완료 체크'}
              </Button>

              {entry.adminUrl && (
                <a
                  href={entry.adminUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1 rounded-md border bg-background px-3 text-xs font-medium text-primary transition-colors hover:bg-muted"
                >
                  파트너센터 정산페이지 열기
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
          </div>

          {/* Editable fields */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="edit-payout-date" className="text-xs">
                입금 예정일
              </Label>
              <Input
                id="edit-payout-date"
                type="date"
                value={payoutDate}
                disabled={!canEdit || saving}
                onChange={(e) => setPayoutDate(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-record-type" className="text-xs">
                정산 구분
              </Label>
              <select
                id="edit-record-type"
                value={recordType}
                disabled={!canEdit || saving}
                onChange={(e) => setRecordType(e.target.value as SettlementRecordType)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
              >
                <option value="actual">확정 실정산</option>
                <option value="projected">예상·확인대기</option>
                <option value="manual">수동 등록</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-expected-amount" className="text-xs">
                입금 예정 금액 (원)
              </Label>
              <Input
                id="edit-expected-amount"
                type="number"
                value={expectedAmount}
                disabled={!canEdit || saving}
                onChange={(e) => setExpectedAmount(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-actual-amount" className="text-xs">
                실제 입금액 (원, 선택)
              </Label>
              <Input
                id="edit-actual-amount"
                type="number"
                placeholder="미입력 시 예정액 기준"
                value={actualAmount}
                disabled={!canEdit || saving}
                onChange={(e) => setActualAmount(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="edit-invoice-method" className="text-xs">
                계산서 발행 방식
              </Label>
              <select
                id="edit-invoice-method"
                value={invoiceMethod}
                disabled={!canEdit || saving}
                onChange={(e) => setInvoiceMethod(e.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
              >
                {INVOICE_METHOD_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">원본 출처 / 귀속월</Label>
              <div className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-xs text-muted-foreground">
                {entry.source} {entry.sourceMonth ? `· ${entry.sourceMonth}` : ''}
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="edit-memo" className="text-xs">
              메모
            </Label>
            <Input
              id="edit-memo"
              value={memo}
              disabled={!canEdit || saving}
              placeholder="정산 내역, 차액 사유 등"
              onChange={(e) => setMemo(e.target.value)}
            />
          </div>
        </div>

        <div className="flex items-center justify-between border-t px-5 py-3">
          {canEdit ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={saving}
              onClick={() => onDelete(entry.id)}
            >
              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
              삭제
            </Button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              닫기
            </Button>
            {canEdit && (
              <Button
                type="button"
                size="sm"
                disabled={saving || !payoutDate || expectedAmount === ''}
                onClick={() =>
                  onSaveEdit(entry.id, {
                    payoutDate,
                    expectedAmount: Number(expectedAmount),
                    actualAmount: actualAmount === '' ? null : Number(actualAmount),
                    recordType,
                    invoiceMethod,
                    memo: memo.trim() || null,
                  })
                }
              >
                <Save className="mr-1.5 h-3.5 w-3.5" />
                변경 저장
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export function CreateEntryModal({
  defaultMonth,
  rules,
  saving,
  onClose,
  onCreate,
}: {
  defaultMonth: string
  rules: SettlementPlatformRuleDto[]
  saving: boolean
  onClose: () => void
  onCreate: (payload: Record<string, unknown>) => Promise<void>
}) {
  const [selectedRuleCode, setSelectedRuleCode] = useState(rules[0]?.platformCode ?? '')
  const [customPlatformName, setCustomPlatformName] = useState('')
  const [payoutDate, setPayoutDate] = useState(`${defaultMonth}-15`)
  const [expectedAmount, setExpectedAmount] = useState('')
  const [recordType, setRecordType] = useState<SettlementRecordType>('actual')
  const [requiresApplication, setRequiresApplication] = useState(
    rules[0]?.requiresApplication ?? false,
  )
  const [invoiceMethod, setInvoiceMethod] = useState(rules[0]?.invoiceMethod ?? '자동발행')
  const [memo, setMemo] = useState('')

  function handleSelectPlatform(code: string) {
    setSelectedRuleCode(code)
    const found = rules.find((r) => r.platformCode === code)
    if (found) {
      setRequiresApplication(found.requiresApplication)
      setInvoiceMethod(found.invoiceMethod)
    }
  }

  const chosenRule = rules.find((r) => r.platformCode === selectedRuleCode)
  const platformName = selectedRuleCode === '__custom__' ? customPlatformName.trim() : chosenRule?.platformName ?? ''
  const platformCode = selectedRuleCode === '__custom__' ? platformName : selectedRuleCode

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="정산 일정 추가"
        className="w-full max-w-md rounded-xl border bg-background shadow-2xl"
      >
        <div className="flex items-center justify-between border-b px-5 py-4">
          <h2 className="text-base font-semibold">정산 일정 추가</h2>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="닫기">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="space-y-3 p-5">
          <div className="space-y-1">
            <Label htmlFor="create-platform" className="text-xs">
              플랫폼 *
            </Label>
            <select
              id="create-platform"
              value={selectedRuleCode}
              onChange={(e) => handleSelectPlatform(e.target.value)}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
            >
              {rules.map((r) => (
                <option key={r.platformCode} value={r.platformCode}>
                  {r.platformName} ({r.invoiceMethod})
                </option>
              ))}
              <option value="__custom__">+ 직접 입력...</option>
            </select>
          </div>

          {selectedRuleCode === '__custom__' && (
            <div className="space-y-1">
              <Label htmlFor="create-custom-platform" className="text-xs">
                플랫폼명 직접 입력 *
              </Label>
              <Input
                id="create-custom-platform"
                value={customPlatformName}
                placeholder="예: 롯데온"
                onChange={(e) => setCustomPlatformName(e.target.value)}
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="create-payout-date" className="text-xs">
                입금 예정일 *
              </Label>
              <Input
                id="create-payout-date"
                type="date"
                value={payoutDate}
                onChange={(e) => setPayoutDate(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="create-amount" className="text-xs">
                입금 예정 금액 (원) *
              </Label>
              <Input
                id="create-amount"
                type="number"
                placeholder="예: 2500000"
                value={expectedAmount}
                onChange={(e) => setExpectedAmount(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="create-record-type" className="text-xs">
                구분
              </Label>
              <select
                id="create-record-type"
                value={recordType}
                onChange={(e) => setRecordType(e.target.value as SettlementRecordType)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
              >
                <option value="actual">확정 실정산</option>
                <option value="projected">예상정산</option>
                <option value="manual">수동 등록</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="create-invoice-method" className="text-xs">
                계산서 발행 방식
              </Label>
              <select
                id="create-invoice-method"
                value={invoiceMethod}
                onChange={(e) => setInvoiceMethod(e.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
              >
                {INVOICE_METHOD_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={requiresApplication}
              onChange={(e) => setRequiresApplication(e.target.checked)}
              className="h-4 w-4 rounded border-input"
            />
            정산신청 필요 (ㅇ)
          </label>

          <div className="space-y-1">
            <Label htmlFor="create-memo" className="text-xs">
              메모
            </Label>
            <Input
              id="create-memo"
              value={memo}
              placeholder="정산 차수 또는 비고"
              onChange={(e) => setMemo(e.target.value)}
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            취소
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || !platformName || !payoutDate || expectedAmount === ''}
            onClick={() =>
              onCreate({
                platformCode,
                platformName,
                payoutDate,
                expectedAmount: Number(expectedAmount),
                recordType,
                requiresApplication,
                applicationStatus: requiresApplication ? 'pending' : 'not_required',
                invoiceMethod,
                invoiceStatus: isManualInvoiceMethod(invoiceMethod) ? 'pending' : 'auto',
                depositStatus: 'pending',
                adminUrl: chosenRule?.adminUrl ?? null,
                memo: memo.trim() || null,
                source: 'manual',
              })
            }
          >
            정산 일정 등록
          </Button>
        </div>
      </div>
    </div>
  )
}

export function RuleEditorModal({
  rule,
  saving,
  onClose,
  onSave,
}: {
  rule: SettlementPlatformRuleDto | null
  saving: boolean
  onClose: () => void
  onSave: (payload: Record<string, unknown>) => Promise<void>
}) {
  const [platformName, setPlatformName] = useState(rule?.platformName ?? '')
  const [platformCode, setPlatformCode] = useState(rule?.platformCode ?? '')
  const [payoutBasis, setPayoutBasis] = useState(rule?.payoutBasis ?? '')
  const [adminUrl, setAdminUrl] = useState(rule?.adminUrl ?? '')
  const [businessRegNo, setBusinessRegNo] = useState(rule?.businessRegNo ?? '')
  const [requiresApplication, setRequiresApplication] = useState(
    rule?.requiresApplication ?? false,
  )
  const [invoiceMethod, setInvoiceMethod] = useState(rule?.invoiceMethod ?? '자동발행')

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={rule ? '플랫폼 정산 규칙 수정' : '플랫폼 정산 규칙 추가'}
        className="w-full max-w-md rounded-xl border bg-background shadow-2xl"
      >
        <div className="flex items-center justify-between border-b px-5 py-4">
          <h2 className="text-base font-semibold">
            {rule ? `${rule.platformName} 정산 규칙 수정` : '플랫폼 정산 규칙 추가'}
          </h2>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="닫기">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="space-y-3 p-5">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="rule-name" className="text-xs">
                플랫폼명 *
              </Label>
              <Input
                id="rule-name"
                value={platformName}
                onChange={(e) => setPlatformName(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-code" className="text-xs">
                플랫폼 코드 *
              </Label>
              <Input
                id="rule-code"
                value={platformCode}
                disabled={Boolean(rule)}
                placeholder="예: ownerclan"
                onChange={(e) => setPlatformCode(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="rule-basis" className="text-xs">
              입금 기준
            </Label>
            <Input
              id="rule-basis"
              value={payoutBasis}
              placeholder="예: 2주뒤 수요일, 익월 5영업일"
              onChange={(e) => setPayoutBasis(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="rule-invoice" className="text-xs">
                세금계산서 발행 방식
              </Label>
              <select
                id="rule-invoice"
                value={invoiceMethod}
                onChange={(e) => setInvoiceMethod(e.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
              >
                {INVOICE_METHOD_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-bizno" className="text-xs">
                사업자등록번호
              </Label>
              <Input
                id="rule-bizno"
                value={businessRegNo}
                placeholder="숫자 10자리"
                onChange={(e) => setBusinessRegNo(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="rule-url" className="text-xs">
              관리자페이지 / 파트너센터 URL
            </Label>
            <Input
              id="rule-url"
              value={adminUrl}
              placeholder="https://..."
              onChange={(e) => setAdminUrl(e.target.value)}
            />
          </div>

          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={requiresApplication}
              onChange={(e) => setRequiresApplication(e.target.checked)}
              className="h-4 w-4 rounded border-input"
            />
            정산신청 필요 (O)
          </label>
        </div>

        <div className="flex justify-end gap-2 border-t px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            취소
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || !platformName.trim()}
            onClick={() =>
              onSave({
                entity: 'rule',
                platformCode: (platformCode || platformName).trim(),
                platformName: platformName.trim(),
                payoutBasis: payoutBasis.trim() || null,
                adminUrl: adminUrl.trim() || null,
                businessRegNo: businessRegNo.trim() || null,
                requiresApplication,
                applicationNote: requiresApplication ? 'ㅇ' : 'X',
                invoiceMethod,
                requiresManualInvoice: isManualInvoiceMethod(invoiceMethod),
              })
            }
          >
            규칙 저장
          </Button>
        </div>
      </div>
    </div>
  )
}
