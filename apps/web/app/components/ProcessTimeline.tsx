'use client';
import { claimTypeLabel } from './ui';
import { LossNoticeEntry, stepActionFa, TimelineStep, withLossNotice } from './WorkflowPanel';
import { blankVal, CaseClaim, CaseNo, DEATH_TYPES, fmtAmount, STATUS_FA, StatusHistoryButton, WF_STEPS } from './case-ui';

const faD = (s: string) => s.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]);
const deskOf = (s?: TimelineStep | null) => (s ? s.branchName || s.stageLabel || s.holderName || '' : '');
/** Where an open step leaves the case, in words: who has it and what is awaited. */
function pendingFa(s: TimelineStep): string {
  const desk = deskOf(s);
  if (s.stage === 'POLICYHOLDER') return s.direction === 'DOWN' ? 'منتظر رفع نقص و ارسال مجدد مدارک' : 'منتظر تکمیل و ارسال مدارک';
  if (s.direction === 'DOWN') {
    if (s.purpose === 'PAYMENT') return s.stage === 'BRANCH' ? `پرونده جهت واریز به ${desk || 'شعبه'} برگشت داده شده` : `دستور پرداخت صادر شده؛ پرونده در ${desk} در مسیر واریز است`;
    return `پرونده برای رفع نقص به ${desk} برگشت داده شده`;
  }
  if (s.stage === 'BRANCH') return `مدارک در ${desk || 'شعبه'} در حال بررسی می‌باشد`;
  if (s.stage === 'COUNCIL') return 'پرونده در شورای فنی در حال بررسی می‌باشد';
  return `مدارک در ${desk || 'مرحلهٔ جاری'} در حال بررسی می‌باشد`;
}
/** What a finished step did, in words — with where the case went next. */
function doneFa(s: TimelineStep, all: TimelineStep[], status?: string | null): string {
  const after = all.filter((x) => x.order > s.order).sort((a, b) => a.order - b.order);
  const next = after.find((x) => x.action !== 'LOSS_NOTICE') ?? null;
  const to = deskOf(next);
  const last = !after.some((x) => x.action !== 'LOSS_NOTICE');
  switch (s.action) {
    case 'SUBMIT': return to ? `مدارک تکمیل و برای ${to} ارسال شد` : 'مدارک تکمیل و ارسال شد';
    case 'FORWARD': return to ? `مدارک بررسی و تایید شد و به ${to} ارسال گردید` : 'مدارک بررسی و تایید شد';
    case 'REFER_COUNCIL': return 'پرونده جهت تصمیم‌گیری به شورای فنی ارجاع شد';
    case 'PAY_ORDER': return to ? `دستور پرداخت صادر و پرونده جهت واریز به ${to} ارسال شد` : 'دستور پرداخت صادر شد';
    case 'RETURN': case 'RETURN_DIRECT': return to ? `پرونده برای رفع نقص به ${to} برگشت داده شد` : 'پرونده برای رفع نقص برگشت داده شد';
    case 'DOWN_FORWARD': return s.purpose === 'PAYMENT' ? `پرونده جهت واریز به ${to || 'مرحلهٔ بعد'} ارسال شد` : `پرونده برای رفع نقص به ${to || 'مرحلهٔ بعد'} ارسال شد`;
    case 'DOWN_DIRECT': return 'پرونده مستقیم برای رفع نقص به بیمه‌گزار برگشت داده شد';
    case 'FIX_HERE': return 'نقص پرونده برطرف و بررسی ادامه یافت';
    case 'MARK_PAID': return 'پرداخت شده (بایگانی)';
    case 'REJECT_FINAL': return 'رد شده و مختومه شده';
    case 'LOSS_NOTICE': return 'اعلام خسارت ثبت شد';
  }
  if (last && status === 'PAID') return 'پرداخت شده (بایگانی)';
  if (s.state === 'REJECTED' || (last && status === 'REJECTED')) return 'رد شده و مختومه شده';
  return stepActionFa(s, all);
}

/**
 * «فرایند رسیدگی پرونده» — shared by the بیمه‌گزار panel («روند پرونده») and the inquiry panel
 * (مشاهده سریع و استعلام پرونده), so both tell the case's story the same way.
 */

const rial = (v?: string | number | null) => (v == null || v === '' ? '—' : `${Number(v).toLocaleString('fa-IR')} ریال`);
/** مبلغ برآوردی is optional at filing: ۰ means it was not entered. */
const est = (v?: string | number | null) => (Number(v) > 0 ? rial(v) : 'ثبت نشده');

/** The plain-language result box at the top (amounts and where the case stands). */
export function ResultBox({ c }: { c: CaseClaim & { payableAmount?: string; paidDate?: string | null; payableKnown?: boolean } }) {
  const paid = c.status === 'PAID';
  return (
    <div className="cu-summary">
      <p>{paid ? 'پروندهٔ خسارت شما بررسی و پرداخت شده است؛ خلاصهٔ آن به شرح زیر است:'
        : c.status === 'REJECTED' ? 'پروندهٔ خسارت شما بررسی و رد شده است؛ دلیل آن در مراحل زیر آمده است.'
        : (() => { const open = [...(c.steps ?? [])].filter((s) => s.state === 'PENDING').sort((a, b) => b.order - a.order)[0]; return open ? `وضعیت فعلی پرونده: ${pendingFa(open)}.` : `پروندهٔ خسارت شما در حال رسیدگی است${c.currentStageLabel ? ` و اکنون نزد «${c.currentStageLabel}» است` : ''}.`; })()}</p>
      <dl>
        <dt>مبلغ خسارت برآوردی:</dt><dd>{est(c.claimedAmount)}</dd>
        <dt>مبلغ خسارت قطعی (تایید شده):</dt><dd>{rial(c.finalizedAmount)}</dd>
        <dt>قابل پرداخت:</dt><dd><b>{rial(c.finalizedAmount || c.payableKnown ? c.payableAmount : null)}</b></dd>
      </dl>
      {paid && <p>دستور پرداخت مبلغ {rial(c.payableAmount)}{c.paidDate && !blankVal(c.paidDate) ? ` در تاریخ ${c.paidDate}` : ''} صادر شده است.</p>}
    </div>
  );
}

/** «فرایند رسیدگی پرونده»: a vertical timeline — filing, then every hand-off, then payment. */
export function ProcessTimeline({ c, fv, splitNumber = false }: { c: CaseClaim & { steps?: TimelineStep[]; lossNotice?: LossNoticeEntry | null; paidDate?: string | null; createdAt?: string | null }; fv: Record<string, string>; splitNumber?: boolean }) {
  // A hand-completed case («ویرایش») tells only what was typed; otherwise the hierarchy's hand-offs.
  const manual = !!c.story?.manual;
  // A case brought in from Excel (or completed by hand without a history): the stages typed for it.
  const typed = manual && !(c.story?.history ?? []).length ? WF_STEPS.filter((s) => (s.date && !blankVal(fv[s.date])) || (s.status && !blankVal(fv[s.status]))) : [];
  const steps = manual ? [] : withLossNotice((c.steps ?? []).filter((s) => s.state !== 'PENDING' || s.order === Math.max(...(c.steps ?? []).map((x) => x.order))), c.lossNotice);
  return (
    <section className="cu-process">
      <h3>فرایند رسیدگی پرونده</h3>
      <ol>
        <li className="is-done">
          <div className="cu-node-t">ثبت پرونده :</div>
          <div className="cu-kv"><b>شماره پرونده :</b>{splitNumber ? <span><CaseNo n={c.claimNumber} /></span> : <span className="latin-digits">{c.claimNumber}</span>}</div>
          <div className="cu-kv"><b>نوع خسارت :</b><span>{claimTypeLabel(c)}</span></div>
          {!(c.imported && (c.status === 'PAID' || c.status === 'REJECTED')) && <div className="cu-kv"><b>تاریخ ثبت پرونده :</b><span>{c.createdAt ?? '—'}</span></div>}
          <div className="cu-kv"><b>{(c.claimTypeDeath ?? DEATH_TYPES.has(c.claimType)) ? 'تاریخ فوت' : 'تاریخ وقوع'} :</b><span>{c.eventDate ?? '—'}</span></div>
          <div className="cu-kv"><b>علت خسارت :</b><span>{fv.cause_of_death || (c as { causeOfDeath?: string | null }).causeOfDeath || fv.death_kind || '—'}</span></div>
          <div className="cu-kv"><b>مبلغ برآوردی :</b><span>{est(c.claimedAmount)}</span></div>
          <div className="cu-kv cu-kv-btns"><StatusHistoryButton story={c.story} /></div>
        </li>
        {manual && (c.story?.history ?? []).map((h, i) => (
          <li key={`m${i}`} className="is-done">
            <div className="cu-node-t">{h.title} :</div>
            <div className="cu-kv"><b>وضعیت :</b><span>{h.detail || '—'}</span></div>
            <div className="cu-kv"><b>تاریخ و ساعت ثبت :</b><span>{h.at}</span></div>
          </li>
        ))}
        {typed.map((s) => (
          <li key={s.label} className="is-done">
            <div className="cu-node-t">{s.label} :</div>
            {s.status && !blankVal(fv[s.status]) && <div className="cu-kv"><b>وضعیت :</b><span>{s.amount ? fmtAmount(fv[s.status]) ?? fv[s.status] : fv[s.status]}</span></div>}
            {s.date && !blankVal(fv[s.date]) && <div className="cu-kv"><b>تاریخ :</b><span>{faD(fv[s.date])}</span></div>}
          </li>
        ))}
        {steps.map((s) => {
          const pending = s.state === 'PENDING';
          const back = s.action === 'RETURN' || s.action === 'RETURN_DIRECT' || s.state === 'REJECTED' || s.state === 'RETURNED_INCOMPLETE';
          return (
            <li key={s.order} className={pending ? 'is-wait' : back ? 'is-back' : 'is-done'}>
              <div className="cu-node-t">{s.stageLabel || s.holderName || 'مرحله'}{s.branchName ? ` — ${s.branchName}` : ''} :</div>
              <div className="cu-kv"><b>وضعیت :</b><span>{pending ? pendingFa(s) : doneFa(s, steps, c.status)}</span></div>
              {s.decidedAt && <div className="cu-kv"><b>تاریخ :</b><span>{s.decidedAt}</span></div>}
              {s.note && <div className="cu-kv"><b>توضیحات :</b><span>{s.note}</span></div>}
              {(s.letters ?? []).map((l) => (
                <div key={l.id} className="cu-kv"><b>نامه :</b><span>{l.number ? `شمارهٔ ${l.number}` : ''}{l.date ? ` — ${l.date}` : ''}{l.subject ? ` — ${l.subject}` : ''}</span></div>
              ))}
            </li>
          );
        })}
        {c.status === 'PAID' && !manual && (
          <li className="is-done">
            <div className="cu-node-t">پرداخت خسارت :</div>
            <div className="cu-kv"><b>وضعیت :</b><span>دستور پرداخت صادر شد</span></div>
            {c.paidDate && !blankVal(c.paidDate) && <div className="cu-kv"><b>تاریخ دستور پرداخت :</b><span>{c.paidDate}</span></div>}
            <div className="cu-kv"><b>مبلغ قابل پرداخت :</b><span>{rial(c.payableAmount)}</span></div>
          </li>
        )}
      </ol>
      <p className="cu-process-foot">وضعیت فعلی: {manual ? (c.story?.caseStage || STATUS_FA[c.status] || c.status)
        : c.status === 'PAID' ? 'پرداخت شده (بایگانی)' : c.status === 'REJECTED' ? 'رد شده و مختومه شده'
        : (() => { const open = steps.filter((s) => s.state === 'PENDING').sort((a, b) => b.order - a.order)[0]; return open ? pendingFa(open) : (STATUS_FA[c.status] ?? c.status); })()}</p>
    </section>
  );
}

/** The rows of «گزارش وضعیت پرونده خسارت» (PDF): the same steps as the timeline above, one per row. */
export function processRows(c: CaseClaim & { steps?: TimelineStep[]; lossNotice?: LossNoticeEntry | null; paidDate?: string | null; createdAt?: string | null; payableAmount?: string }, fv: Record<string, string>) {
  const rows: { stage: string; status: string; date: string; note: string }[] = [];
  const manual = !!c.story?.manual;
  if (!(c.imported && (c.status === 'PAID' || c.status === 'REJECTED'))) rows.push({ stage: 'ثبت پرونده', status: 'ثبت شد', date: c.createdAt ?? '', note: claimTypeLabel(c) });
  if (manual) for (const h of c.story?.history ?? []) rows.push({ stage: h.title, status: h.detail || '', date: h.at, note: '' });
  if (manual && !(c.story?.history ?? []).length) {
    for (const s of WF_STEPS) {
      const st = s.status && !blankVal(fv[s.status]) ? (s.amount ? fmtAmount(fv[s.status]) ?? fv[s.status] : fv[s.status]) : '';
      const dt = s.date && !blankVal(fv[s.date]) ? faD(fv[s.date]) : '';
      if (st || dt) rows.push({ stage: s.label, status: st, date: dt, note: '' });
    }
  }
  if (!manual) {
    const steps = withLossNotice((c.steps ?? []).filter((s) => s.state !== 'PENDING' || s.order === Math.max(...(c.steps ?? []).map((x) => x.order))), c.lossNotice);
    for (const s of steps) {
      const pending = s.state === 'PENDING';
      rows.push({
        stage: `${s.stageLabel || s.holderName || 'مرحله'}${s.branchName ? ` — ${s.branchName}` : ''}`,
        status: pending ? pendingFa(s) : doneFa(s, steps, c.status),
        date: s.decidedAt ?? '',
        note: [s.note, ...(s.letters ?? []).map((l) => `نامه ${l.number ?? ''}${l.date ? ` (${l.date})` : ''}`)].filter(Boolean).join(' — '),
      });
    }
    if (c.status === 'PAID') rows.push({ stage: 'پرداخت خسارت', status: 'دستور پرداخت صادر شد', date: c.paidDate && !blankVal(c.paidDate) ? c.paidDate : '', note: c.payableAmount ? rial(c.payableAmount) : '' });
  }
  return rows;
}

/**
 * The body of «گزارش وضعیت پرونده خسارت» as the designer drew it: company and name on the right, the dates on the
 * left, the stages table, then «توضیحات پرونده». Laid on the letterhead by downloadBrandedPdf.
 */
export function StatusReportBody({ c, fv, notes }: { c: any; fv: Record<string, string>; notes: string }) {
  const isDeath = c.claimTypeDeath ?? DEATH_TYPES.has(c.claimType);
  const rows = processRows(c, fv);
  return (
    <div className="pdf-r">
      <div className="pdf-r-info">
        <div><b>شرکت:</b> {c.policyholderCompany?.name || fv.company_name || '—'}</div>
        <div><b>تاریخ ثبت اولیه:</b> {c.createdAt?.split(' ')[0] || '—'}</div>
        <div><b>{isDeath ? 'نام متوفی' : 'نام بیمه‌شده'}:</b> {c.deceasedName ? `${isDeath ? 'مرحوم ' : ''}${c.deceasedName}` : '—'}</div>
        <div><b>تاریخ پرداخت:</b> {c.paidDate && !blankVal(c.paidDate) ? c.paidDate : '—'}</div>
      </div>
      <table className="pdf-r-table">
        <thead><tr><th>مرحله</th><th>وضعیت</th><th>تاریخ</th><th>توضیحات</th></tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={i}><td>{r.stage}</td><td>{r.status}</td><td>{r.date.split(' ')[0]}</td><td>{r.note}</td></tr>)}
          {Array.from({ length: Math.max(0, 6 - rows.length) }, (_, i) => <tr key={`e${i}`}><td /><td /><td /><td /></tr>)}
        </tbody>
      </table>
      <div className="pdf-r-notes">
        <div className="pdf-r-notes-h"><b>توضیحات پرونده:</b></div>
        <p>{notes}</p>
      </div>
    </div>
  );
}
