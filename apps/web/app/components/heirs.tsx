'use client';
import { useEffect, useState } from 'react';
import { client, Realm } from '../../lib/client';
import { UploadButton } from './upload';
import { Flash } from './Toaster';

/**
 * «فرم تعیین/تغییر ذینفع» on a case: دارد → the form and each ذینفع (name, شبا; کد ملی and سهم ٪ if known);
 * ندارد → the انحصار وراثت certificate. The choice is `beneficiaryType`, and the API takes the other
 * document off the checklist. `BeneficiaryChoice` sits in the بیمه‌گزار's checklist, `HeirsCard` on the staff case page.
 */
export const BENEFICIARY_FORM = 'beneficiary_form'; // required document «فرم تعیین/تغییر ذینفع»
export const INHERITANCE_CERT = 'inheritance_cert'; // required document «گواهی انحصار وراثت»
export const NO_FORM_LETTER = 'no_beneficiary_form_letter'; // «نامه بیمه‌گزار مبنی بر پر نکردن فرم ذینفع» (with ندارد)
const HAS_FORM = 'ذینفع قانونی'; const NO_FORM = 'وراث قانونی';
/** «بیمه گزار»: paid to the بیمه‌گزار, who pays whoever should receive it (no people or documents here). */
export const TO_POLICYHOLDER = 'بیمه گزار';
export const BENEFICIARY_KINDS = [HAS_FORM, NO_FORM, TO_POLICYHOLDER];
const CHOICES: [string, string][] = [[HAS_FORM, 'دارد'], [NO_FORM, 'ندارد'], [TO_POLICYHOLDER, 'بیمه گزار']];
/** «تصویر مدارک ذینفع/ذینفعان»: the three choices as panel 1 names them. */
export const BEN_CHOICES: [string, string][] = [[HAS_FORM, 'ذینفع های منتخب'], [NO_FORM, 'حصر وراثت'], [TO_POLICYHOLDER, 'بیمه گزار']];
export const BEN_FA: Record<string, string> = Object.fromEntries(BEN_CHOICES);
const FORM_ACCEPT = '.pdf,.jpg,.jpeg,.png,.doc,.docx';

export interface HeirRow { fullName: string; relation: string; nationalCode: string; iban: string; share: string; fatherName: string; birthCertNo: string }
const EMPTY_ROW: HeirRow = { fullName: '', relation: '', nationalCode: '', iban: '', share: '', fatherName: '', birthCertNo: '' };
/** «۳۳٫۵» / «33.5» / «33/5» → 33.5; '' → null; anything else → NaN. */
const shareNum = (s: string): number | null => {
  const a = toAscii(s).trim().replace(/[٫/,]/g, '.').replace(/%|٪/g, '');
  return a ? Number(a) : null;
};
const shareOk = (s: string) => { const n = shareNum(s); return n === null || (Number.isFinite(n) && n >= 0 && n <= 100); };
const faN = (n: number) => n.toLocaleString('fa-IR', { maximumFractionDigits: 2 });
/** نسبت ذینفع با بیمه‌شدهٔ اصلی */
const RELATIONS = ['همسر', 'فرزند', 'پدر', 'مادر', 'خواهر', 'برادر', 'سایر'];

const toAscii = (s: string) => s.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
/** «IR06 2960 …», Persian digits or the 24 digits alone → «IR» + 24 digits. */
export const normIban = (s: string) => {
  const a = toAscii(s).replace(/[\s-]/g, '').toUpperCase();
  return /^\d{24}$/.test(a) ? `IR${a}` : a;
};
/** Iranian شبا: IR + 24 digits, ISO 13616 mod-97 checksum (the server checks it again). */
export function ibanOk(input: string): boolean {
  const s = normIban(input);
  if (!/^IR\d{24}$/.test(s)) return false;
  const r = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const ch of r) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1;
}
/** کد ملی checksum (the server checks it again). */
export function nationalCodeOk(input: string): boolean {
  const c = toAscii(input).trim();
  if (!/^\d{10}$/.test(c) || /^(\d)\1{9}$/.test(c)) return false;
  const sum = c.slice(0, 9).split('').reduce((t, d, i) => t + Number(d) * (10 - i), 0);
  const r = sum % 11;
  return Number(c[9]) === (r < 2 ? r : 11 - r);
}
const filled = (rows: HeirRow[]) => rows.filter((h) => h.fullName.trim() || h.iban.trim() || h.nationalCode.trim() || h.share.trim());
/** Why these rows can't be saved (null = fine). */
function rowsProblem(rows: HeirRow[]): string | null {
  for (const h of rows) {
    if (h.fullName.trim().length < 2) return 'نام و نام خانوادگی هر ذینفع را بنویسید.';
    if (h.nationalCode.trim() && !nationalCodeOk(h.nationalCode)) return `کد ملی «${h.fullName.trim()}» نامعتبر است (یا خالی بگذارید).`;
    if (h.iban.trim() && !ibanOk(h.iban)) return `شماره شبای «${h.fullName.trim()}» نامعتبر است (IR و ۲۴ رقم، یا خالی بگذارید).`;
    if (!shareOk(h.share)) return `سهم «${h.fullName.trim()}» باید عددی بین ۰ تا ۱۰۰ باشد (یا خالی بگذارید).`;
  }
  if (rows.reduce((t, h) => t + (shareNum(h.share) ?? 0), 0) > 100.001) return 'جمع سهم ذینفعان بیش از ۱۰۰ درصد است.';
  return null;
}
const rowsBody = (rows: HeirRow[]) => rows.map((h) => ({
  fullName: h.fullName.trim(), relation: h.relation.trim(), iban: normIban(h.iban),
  ...(h.nationalCode.trim() ? { nationalCode: toAscii(h.nationalCode).trim() } : {}),
  ...(shareNum(h.share) !== null ? { sharePercent: shareNum(h.share)! } : {}),
  ...(h.fatherName.trim() ? { fatherName: h.fatherName.trim() } : {}),
  ...(h.birthCertNo.trim() ? { birthCertNo: toAscii(h.birthCertNo).trim() } : {}),
}));
const toRow = (h: { fullName: string; relation?: string; nationalCode: string; iban: string; sharePercent?: number | null; fatherName?: string; birthCertNo?: string }): HeirRow =>
  ({ fullName: h.fullName, relation: h.relation ?? '', nationalCode: h.nationalCode, iban: h.iban, share: h.sharePercent != null ? String(h.sharePercent) : '', fatherName: h.fatherName ?? '', birthCertNo: h.birthCertNo ?? '' });

/** Name, نسبت, کد ملی (optional), سهم ٪ (optional) + شبا rows with add / remove. */
function HeirRows({ rows, onChange, disabled, check }: { rows: HeirRow[]; onChange: (rows: HeirRow[]) => void; disabled?: boolean; check?: IbanCheck | null }) {
  const set = (i: number, k: keyof HeirRow, x: string) => onChange(rows.map((h, j) => (j === i ? { ...h, [k]: x } : h)));
  return (
    <div className="space-y-2">
      {rows.map((h, i) => {
        const badIban = h.iban.trim().length >= 10 && !ibanOk(h.iban);
        const badCode = h.nationalCode.trim().length >= 10 && !nationalCodeOk(h.nationalCode);
        const badShare = !shareOk(h.share);
        const ltr = { direction: 'ltr', textAlign: 'right' } as const;
        return (
          <div key={i} className="grid gap-2 items-start grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,.55fr)_minmax(0,.8fr)_minmax(0,.45fr)_minmax(0,1.3fr)_auto]">
            <input className="input" value={h.fullName} disabled={disabled} onChange={(e) => set(i, 'fullName', e.target.value)} placeholder="نام و نام خانوادگی" maxLength={120} />
            <select className="input" value={h.relation} disabled={disabled} onChange={(e) => set(i, 'relation', e.target.value)} aria-label="نسبت با بیمه‌شدهٔ اصلی" title="نسبت با بیمه‌شدهٔ اصلی">
              <option value="">— نسبت —</option>
              {[...new Set([...RELATIONS, ...(h.relation ? [h.relation] : [])])].map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <div>
              <input className="input latin-digits" value={h.nationalCode} disabled={disabled} onChange={(e) => set(i, 'nationalCode', e.target.value)} placeholder="کد ملی" inputMode="numeric" maxLength={10}
                style={{ ...ltr, ...(badCode ? { borderColor: 'var(--danger)' } : {}) }} />
              {badCode && <div className="text-xs mt-1" style={{ color: 'var(--danger)' }}>کد ملی نامعتبر است</div>}
            </div>
            <div>
              <input className="input latin-digits" value={h.share} disabled={disabled} onChange={(e) => set(i, 'share', e.target.value)} placeholder="سهم ٪" inputMode="decimal" maxLength={6}
                aria-label="سهم (درصد)" title="سهم این ذینفع طبق فرم (درصد)؛ اگر در فرم نیامده خالی بگذارید" style={{ ...ltr, ...(badShare ? { borderColor: 'var(--danger)' } : {}) }} />
              {badShare && <div className="text-xs mt-1" style={{ color: 'var(--danger)' }}>۰ تا ۱۰۰</div>}
            </div>
            <div>
              <input className="input latin-digits" value={h.iban} disabled={disabled} onChange={(e) => set(i, 'iban', e.target.value)} placeholder="شماره شبا: IR000000000000000000000000" maxLength={34}
                style={{ ...ltr, ...(badIban ? { borderColor: 'var(--danger)' } : {}) }} />
              {badIban && <div className="text-xs mt-1" style={{ color: 'var(--danger)' }}>شماره شبا نامعتبر است</div>}
            </div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={disabled || rows.length === 1} onClick={() => onChange(rows.filter((_, j) => j !== i))} title="حذف این ردیف" style={{ color: 'var(--danger)' }}>✕</button>
            {/* For the payment order (حوالهٔ پرداخت), as on the insurer's «گیرندگان خسارت» table */}
            <div className="md:col-span-6 grid gap-2 grid-cols-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2.8fr)]">
              <input className="input" value={h.fatherName} disabled={disabled} onChange={(e) => set(i, 'fatherName', e.target.value)} placeholder="نام پدر" maxLength={60} />
              <input className="input latin-digits" value={h.birthCertNo} disabled={disabled} onChange={(e) => set(i, 'birthCertNo', e.target.value)} placeholder="شماره شناسنامه" inputMode="numeric" maxLength={12} style={ltr} />
              {check && <IbanCheckCell check={check} nationalCode={h.nationalCode} iban={h.iban} />}
            </div>
          </div>
        );
      })}
      <button type="button" className="btn btn-ghost btn-sm" disabled={disabled || rows.length >= 30} onClick={() => onChange([...rows, { ...EMPTY_ROW }])}>+ افزودن ذینفع</button>
    </div>
  );
}

/** «استعلام تطابق شبا و کد ملی»: operators only, while Super Admin has it on. */
export interface IbanCheck { claimId: string; needsBirthDate: boolean }
/** Operators' realm only: null when the check is off (or for the بیمه‌گزار). */
export function useIbanCheck(claimId: string, realm: Realm): IbanCheck | null {
  const [c, setC] = useState<IbanCheck | null>(null);
  useEffect(() => {
    if (realm !== 'org') return;
    client.get<{ enabled: boolean; needsBirthDate: boolean }>(`/claims/${claimId}/heirs/iban-check`, 'org').then((r) => setC(r.enabled ? { claimId, needsBirthDate: r.needsBirthDate } : null)).catch(() => setC(null));
  }, [claimId, realm]);
  return c;
}
function IbanCheckCell({ check, nationalCode, iban }: { check: IbanCheck; nationalCode: string; iban: string }) {
  const [birth, setBirth] = useState('');
  const [r, setR] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = nationalCodeOk(nationalCode) && ibanOk(iban) && (!check.needsBirthDate || /^[\d۰-۹]{4}\/[\d۰-۹]{1,2}\/[\d۰-۹]{1,2}$/.test(birth.trim()));
  const run = async () => {
    setBusy(true); setR(null);
    try {
      const x = await client.post<{ matched: boolean }>(`/claims/${check.claimId}/heirs/iban-check`, { nationalCode: toAscii(nationalCode).trim(), iban: normIban(iban), ...(check.needsBirthDate ? { birthDate: toAscii(birth).trim() } : {}) }, 'org');
      setR(x.matched ? { ok: true, text: 'شبا متعلق به همین کد ملی است' } : { ok: false, text: 'شبا متعلق به این کد ملی نیست' });
    } catch (e: any) { setR({ ok: false, text: e.message }); } finally { setBusy(false); }
  };
  return (
    <div className="flex items-center gap-2 flex-wrap">
      {check.needsBirthDate && <input className="input latin-digits" style={{ maxWidth: 130, direction: 'ltr', textAlign: 'right' }} value={birth} onChange={(e) => setBirth(e.target.value)} placeholder="تاریخ تولد ۱۳۶۵/۰۱/۳۱" aria-label="تاریخ تولد ذینفع" />}
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !ready} onClick={run}>{busy ? '…' : 'استعلام شبا'}</button>
      {r && <span className="text-xs font-bold" style={{ color: r.ok ? '#0f7a55' : 'var(--danger)' }}>{r.text}</span>}
    </div>
  );
}

interface HeirsData { beneficiaryType: string | null; canEdit: boolean; match?: { at: string; by: string | null } | null; canMatch?: boolean; payeesProblem?: string | null; form: { id: string; fileName: string } | null; heirs: { id: string; fullName: string; relation?: string; nationalCode: string; iban: string; sharePercent?: number | null; fatherName?: string; birthCertNo?: string }[] }

/**
 * In the checklist's beneficiary row: asks دارد / ندارد; on دارد also takes each ذینفع.
 * `onChosen` reloads the checklist, `onMissing` tells the page that دارد was chosen with nobody saved yet.
 */
export function BeneficiaryChoice({ claimId, realm, onChosen, onMissing }: { claimId: string; realm: Realm; onChosen: () => void; onMissing?: (missing: boolean) => void }) {
  const base = `${realm === 'customer' ? '/customer/claims' : '/claims'}/${claimId}`;
  const [d, setD] = useState<HeirsData | null>(null);
  const [rows, setRows] = useState<HeirRow[]>([{ ...EMPTY_ROW }]);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const show = (x: HeirsData) => {
    setD(x); setDirty(false);
    setRows(x.heirs.length ? x.heirs.map(toRow) : [{ ...EMPTY_ROW }]);
    onMissing?.((x.beneficiaryType === HAS_FORM || x.beneficiaryType === NO_FORM) && x.heirs.length === 0);
  };
  useEffect(() => { client.get<HeirsData>(`${base}/heirs`, realm).then(show).catch(() => setD(null)); /* eslint-disable-next-line */ }, [claimId]);
  if (!d) return null;

  const put = async (beneficiaryType: string, list: HeirRow[]) => {
    setBusy(true); setError('');
    try { show(await client.put<HeirsData>(`${base}/heirs`, { beneficiaryType, heirs: rowsBody(list) }, realm)); onChosen(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const choose = (kind: string) => {
    if (kind === d.beneficiaryType) return;
    if (kind === TO_POLICYHOLDER && d.heirs.length && !window.confirm('ذینفعان ثبت‌شده حذف می‌شوند. ادامه می‌دهید؟')) return;
    put(kind, kind === TO_POLICYHOLDER ? [] : filled(rows).filter((h) => !rowsProblem([h])));
  };
  const save = () => {
    const list = filled(rows);
    const problem = list.length ? rowsProblem(list) : 'مشخصات دست‌کم یک ذینفع را بنویسید.';
    if (problem) return setError(problem);
    put(d.beneficiaryType === NO_FORM ? NO_FORM : HAS_FORM, list);
  };

  return (
    <div className="mt-3 space-y-3 text-sm">
      <Flash text={error} ok={false} />
      {d.canEdit && (
        <div className="flex items-center gap-2 flex-wrap">
          <b>فرم تعیین/تغییر ذینفع:</b>
          {CHOICES.map(([k, l]) => (
            <button key={k} type="button" disabled={busy} onClick={() => choose(k)} className={`btn btn-sm ${d.beneficiaryType === k ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={d.beneficiaryType === k}>{l}</button>
          ))}
        </div>
      )}
      {d.beneficiaryType === TO_POLICYHOLDER && <p className="text-xs" style={{ color: 'var(--muted)' }}>خسارت در وجه بیمه‌گزار پرداخت می‌شود و بیمه‌گزار آن را به گیرندگان می‌پردازد؛ مدرک یا مشخصات ذینفع لازم نیست.</p>}
      {(d.beneficiaryType === HAS_FORM || d.beneficiaryType === NO_FORM) && (d.canEdit ? (
        <div className="space-y-2">
          <div className="font-bold">{d.beneficiaryType === NO_FORM ? 'مشخصات وراث قانونی (طبق گواهی حصر وراثت) *' : 'مشخصات ذینفعان *'}</div>
          <HeirRows rows={rows} onChange={(r) => { setRows(r); setDirty(true); onMissing?.(true); }} disabled={busy} />
          <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={busy || !dirty}>{busy ? '…' : dirty ? 'ذخیرهٔ ذینفعان' : 'ذخیره شد'}</button>
        </div>
      ) : d.heirs.length > 0 && (
        <ul className="space-y-1">{d.heirs.map((h) => <li key={h.id}>{h.fullName}{h.relation ? ` (${h.relation})` : ''}{h.nationalCode ? <> — <bdi className="latin-digits">{h.nationalCode}</bdi></> : null}{h.sharePercent != null ? ` — سهم ${faN(h.sharePercent)}٪` : ''} — <bdi className="latin-digits">{h.iban}</bdi></li>)}</ul>
      ))}
    </div>
  );
}

/**
 * «تصویر مدارک ذینفع/ذینفعان» on panel 1: ذینفع های منتخب / حصر وراثت / بیمه گزار. The choice decides the
 * documents of the group (the checklist lists them); with ذینفع های منتخب their details can be written too.
 */
export function BeneficiaryGroup({ claimId, realm, onChosen }: { claimId: string; realm: Realm; onChosen: () => void | Promise<unknown> }) {
  const base = `${realm === 'customer' ? '/customer/claims' : '/claims'}/${claimId}`;
  const check = useIbanCheck(claimId, realm);
  const [d, setD] = useState<HeirsData | null>(null);
  const [rows, setRows] = useState<HeirRow[]>([{ ...EMPTY_ROW }]);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null); // the choice just clicked, lit at once while it is saved
  const show = (x: HeirsData) => { setD(x); setDirty(false); setRows(x.heirs.length ? x.heirs.map(toRow) : [{ ...EMPTY_ROW }]); };
  useEffect(() => { client.get<HeirsData>(`${base}/heirs`, realm).then(show).catch(() => setD(null)); /* eslint-disable-next-line */ }, [claimId]);
  if (!d) return null;
  const put = async (beneficiaryType: string, list: HeirRow[]) => {
    setBusy(true); setError(''); setOk('');
    try {
      const x = await client.put<HeirsData>(`${base}/heirs`, { beneficiaryType, heirs: rowsBody(list) }, realm);
      await onChosen(); // the list's documents and this group change together (one smooth step)
      show(x); return true;
    } catch (e: any) { setError(e.message); return false; } finally { setBusy(false); setPending(null); }
  };
  const choose = (kind: string) => {
    if (busy || kind === d.beneficiaryType) return;
    if (kind !== HAS_FORM && d.heirs.length && !window.confirm('مشخصات ذینفعان ثبت‌شده حذف می‌شود. ادامه می‌دهید؟')) return;
    setPending(kind);
    put(kind, kind === HAS_FORM ? filled(rows).filter((h) => !rowsProblem([h])) : []);
  };
  const save = async () => {
    const list = filled(rows);
    const problem = rowsProblem(list);
    if (problem) return setError(problem);
    if (await put(HAS_FORM, list)) setOk('ذخیره شد');
  };
  return (
    <div className="sdoc-ben space-y-3 text-sm">
      <Flash text={error} ok={false} />
      <div className="sdoc-ben-choices" role="group" aria-label="نوع ذینفع">
        {BEN_CHOICES.map(([k, l]) => (
          <button key={k} type="button" disabled={!d.canEdit} aria-busy={pending === k} onClick={() => choose(k)} className={`sdoc-ben-btn${(pending ?? d.beneficiaryType) === k ? ' is-on' : ''}${pending === k ? ' is-saving' : ''}`} aria-pressed={(pending ?? d.beneficiaryType) === k}>{l}</button>
        ))}
      </div>
      {d.beneficiaryType === HAS_FORM && (
        <div className="space-y-2 sdoc-ben-form">
          <div className="font-bold">مشخصات ذینفعان</div>
          <HeirRows rows={rows} onChange={(r) => { setRows(r); setDirty(true); setOk(''); }} disabled={busy || !d.canEdit} check={check} />
          {d.canEdit && <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={busy || !dirty}>{busy ? '…' : 'ذخیرهٔ ذینفعان'}</button>}
          {ok && <span className="text-xs font-bold mr-2" style={{ color: '#0f7a55' }}>{ok}</span>}
        </div>
      )}
    </div>
  );
}

/** On the case: kind, the form and the people; edit + re-upload for whoever may change them. */
export function HeirsCard({ claimId, realm, className = 'card p-4', onChanged }: { claimId: string; realm: Realm; className?: string; onChanged?: () => void }) {
  const base = `${realm === 'customer' ? '/customer/claims' : '/claims'}/${claimId}`;
  const check = useIbanCheck(claimId, realm);
  const [d, setD] = useState<HeirsData | null>(null);
  const [edit, setEdit] = useState<{ beneficiaryType: string; heirs: HeirRow[] } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => client.get<HeirsData>(`${base}/heirs`, realm).then(setD).catch(() => setD(null));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [claimId]);

  if (!d || (!d.beneficiaryType && !d.heirs.length && !d.form && !d.canEdit)) return null;
  const save = async () => {
    if (!edit) return;
    const rows = edit.beneficiaryType === TO_POLICYHOLDER ? [] : filled(edit.heirs);
    const problem = rowsProblem(rows);
    if (problem) return setError(problem);
    setBusy(true); setError('');
    try {
      setD(await client.put<HeirsData>(`${base}/heirs`, { beneficiaryType: edit.beneficiaryType || undefined, heirs: rowsBody(rows) }, realm));
      setEdit(null);
      onChanged?.(); // the case's document list follows the kind (ذینفع های منتخب / حصر وراثت / بیمه گزار)
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  return (
    <div className={className}>
      <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
        <h3 className="font-extrabold">ذینفع / وراث قانونی{d.beneficiaryType ? <span className="badge badge-info mr-2">{BEN_FA[d.beneficiaryType] ?? d.beneficiaryType}</span> : null}</h3>
        {d.canEdit && !edit && (
          <div className="flex gap-2 no-print">
            <UploadButton accept={FORM_ACCEPT} maxMB={15} title="فرم تعیین ذینفع / وراث" camera cameraOnly={realm === 'customer'}
              onUpload={async (file, onP) => { const fd = new FormData(); fd.append('file', file); await client.upload(`${base}/documents?docCode=${BENEFICIARY_FORM}`, fd, realm, onP); await load(); onChanged?.(); }}>
              {d.form ? 'بارگذاری دوبارهٔ فرم' : 'بارگذاری فرم'}
            </UploadButton>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setError(''); setEdit({ beneficiaryType: d.beneficiaryType ?? '', heirs: d.heirs.length ? d.heirs.map(toRow) : [{ ...EMPTY_ROW }] }); }}>ویرایش ذینفعان</button>
          </div>
        )}
      </div>
      <Flash text={error} ok={false} />
      {d.payeesProblem && <div className="alert-warning text-xs mb-3">پیش از دستور پرداخت: {d.payeesProblem}.</div>}
      {/* «تطابق ذینفعان»: the کارگزاری confirms them before «ارسال به شعبه» */}
      {(d.match || d.canMatch) && !edit && (
        <div className={`heirs-match${d.match ? ' is-done' : ''}`}>
          {d.match ? <span>✓ تطابق ذینفعان انجام شد — {d.match.by ? `${d.match.by}، ` : ''}{d.match.at}</span> : <span>تطابق ذینفعان انجام نشده است</span>}
          {d.canMatch && !d.match && (
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={async () => {
              setBusy(true); setError('');
              try { setD(await client.post<HeirsData>(`${base}/heirs/match`, {}, realm)); onChanged?.(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
            }}>تطابق ذینفعان انجام شد</button>
          )}
        </div>
      )}
      <div className="text-sm mb-3 flex items-center gap-2 flex-wrap">
        <b>فرم تعیین ذینفع / وراث:</b>
        {d.form
          ? <button type="button" className="underline" style={{ color: 'var(--brand)' }} onClick={() => client.view(`${base}/documents/${d.form!.id}/file`, realm).catch((e) => setError(e.message))}><bdi>{d.form.fileName}</bdi></button>
          : <span style={{ color: 'var(--muted)' }}>بارگذاری نشده</span>}
      </div>
      {edit ? (
        <div className="space-y-3">
          <div className="max-w-xs">
            <label className="label">نوع ذینفع</label>
            <select className="input" value={edit.beneficiaryType} onChange={(e) => setEdit({ ...edit, beneficiaryType: e.target.value })}>
              <option value="">— تعیین نشده —</option>
              {[...new Set([...BENEFICIARY_KINDS, ...(edit.beneficiaryType ? [edit.beneficiaryType] : [])])].map((k) => <option key={k} value={k}>{BEN_FA[k] ?? k}</option>)}
            </select>
          </div>
          {edit.beneficiaryType !== TO_POLICYHOLDER && <HeirRows rows={edit.heirs} onChange={(heirs) => setEdit({ ...edit, heirs })} disabled={busy} check={check} />}
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={busy}>{busy ? '…' : 'ذخیره'}</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEdit(null)} disabled={busy}>انصراف</button>
          </div>
        </div>
      ) : d.beneficiaryType === TO_POLICYHOLDER ? (
        <p className="text-sm" style={{ color: 'var(--muted)' }}>خسارت در وجه بیمه‌گزار پرداخت می‌شود؛ بیمه‌گزار آن را به گیرندگان می‌پردازد.</p>
      ) : d.heirs.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--muted)' }}>ذینفع / وارثی ثبت نشده است.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="table text-sm w-full">
            <thead><tr><th style={{ width: 40 }}>#</th><th>نام و نام خانوادگی</th><th>نام پدر</th><th>شماره شناسنامه</th><th>نسبت</th><th>کد ملی</th><th>سهم</th><th>شماره شبا</th></tr></thead>
            <tbody>
              {d.heirs.map((h, i) => (
                <tr key={h.id}><td>{(i + 1).toLocaleString('fa-IR')}</td><td>{h.fullName}</td><td>{h.fatherName || '—'}</td><td className="latin-digits">{h.birthCertNo || '—'}</td><td>{h.relation || '—'}</td><td className="latin-digits" style={{ direction: 'ltr', textAlign: 'right' }}>{h.nationalCode || '—'}</td><td>{h.sharePercent != null ? `${faN(h.sharePercent)}٪` : '—'}</td><td className="latin-digits" style={{ direction: 'ltr', textAlign: 'right' }}>{h.iban}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
