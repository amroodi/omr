'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toGregorian } from 'jalaali-js';
import { client, getToken } from '../../../lib/client';
import { kindName, Line, useCatalog } from '../../../lib/line';
import { ErrorBox, Spinner } from '../../components/ui';
import { JalaliDatePicker } from '../../components/JalaliDatePicker';
import { UploadButton } from '../../components/upload';
import { Flash } from '../../components/Toaster';

interface Contract { id: string; line: Line | null; lineLabel: string | null; policyNumber: string | null; startIso?: string | null; endIso?: string | null; insurerTenantId: string; insurerName: string; startDate: string | null; endDate: string | null; isActive: boolean; inForce: boolean }
interface Company { id: string; name: string; code: string | null; isActive: boolean; brokerTenantId: string; brokerName: string; hasPassword: boolean; mustChangePassword?: boolean; passwordSetAt: string | null; lines: Line[]; contracts: Contract[] }
interface Opt { id: string; name: string; slug: string; manualCompletion?: boolean; spareDesk?: boolean }
interface Cred { code: string; name: string; password: string }
interface ImportResult {
  sheets: { name: string; line: Line; rows: number }[]; companiesCreated: number; companiesUpdated: number;
  contractsCreated: number; contractsUpdated: number; contractsSkipped: number; errors: { sheet: string; row: number; message: string }[]; credentials: Cred[];
}

interface NumbersResult {
  dryRun: boolean; rows: number; companiesCreated: number; companiesRenamed: number; contractsUpdated: number; contractsCreated: number; casesMoved: number;
  changes: { company: string; code: string; from: string | null; to: string; unit: string | null; group: string | null }[];
  leftAlone: { company: string; code: string; number: string | null }[];
  errors: { sheet: string; row: number; message: string }[]; credentials: Cred[];
}

const faN = (n: number) => n.toLocaleString('fa-IR');
const toAscii = (s: string) => s.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
const jToIso = (v: string) => {
  const p = toAscii(v).split('/').map((x) => parseInt(x, 10));
  if (p.length !== 3 || p.some((n) => !n)) return null;
  const { gy, gm, gd } = toGregorian(p[0], p[1], p[2]);
  return new Date(gy, gm - 1, gd).toISOString();
};

/** Save logins as a CSV that Excel opens with Persian intact (UTF-8 BOM). */
function downloadCreds(rows: Cred[], name = 'policyholder-logins.csv') {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const csv = '﻿' + ['کد بیمه‌گزار,نام بیمه‌گزار,رمز عبور', ...rows.map((r) => [r.code, r.name, r.password].map(esc).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}

/**
 * «بیمه‌گزاران» (Super Admin): every brokerage's بیمه‌گزار companies with their login (کد بیمه‌گزار +
 * password) and بیمه‌نامه‌ها per line and year. The insurer's yearly Excel export is imported here;
 * new policy numbers for the next year can also be added by hand.
 */
export default function AdminPolicyholders() {
  const catalog = useCatalog(); // نوع بیمه‌نامه (Super Admin › انواع بیمه‌نامه)
  const router = useRouter();
  const [opts, setOpts] = useState<{ brokers: Opt[]; insurers: Opt[] } | null>(null);
  const [broker, setBroker] = useState('');
  const [insurer, setInsurer] = useState('');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Company[] | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  // «به‌روزرسانی شماره بیمه‌نامه‌ها»: the file is previewed first, then applied.
  const [numbers, setNumbers] = useState<{ file: File; r: NumbersResult } | null>(null);
  const [applying, setApplying] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [cred, setCred] = useState<Cred | null>(null);
  const [nc, setNc] = useState({ line: 'LIFE' as Line, policyNumber: '', start: '', end: '', insurerTenantId: '' });
  const [newCo, setNewCo] = useState({ name: '', code: '', line: 'LIFE' as Line, policyNumber: '', start: '', end: '' });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Editing: the open company's name / code / status, and one بیمه‌نامه row at a time.
  const [editCo, setEditCo] = useState<{ id: string; name: string; code: string; isActive: boolean } | null>(null);
  const [editK, setEditK] = useState<{ id: string; line: Line; policyNumber: string; insurerTenantId: string; start: string; end: string; isActive: boolean } | null>(null);
  const [busyDel, setBusyDel] = useState(false);

  useEffect(() => {
    if (!getToken('super')) { router.push('/admin/login'); return; }
    client.get<{ brokers: Opt[]; insurers: Opt[] }>('/admin/policyholders/options', 'super').then((o) => {
      setOpts(o);
      // ?broker=<id> (from «کاربران پنل‌ها») opens that brokerage's companies.
      const want = new URLSearchParams(window.location.search).get('broker');
      setBroker((o.brokers.find((b) => b.id === want) ?? o.brokers.find((b) => b.slug === 'damuon') ?? o.brokers[0])?.id ?? '');
      setInsurer((o.insurers.find((i) => i.slug === 'alborz') ?? o.insurers[0])?.id ?? '');
    }).catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = () => {
    if (!broker) return;
    const p = new URLSearchParams({ brokerTenantId: broker }); if (q.trim()) p.set('q', q.trim());
    client.get<Company[]>(`/admin/policyholders?${p}`, 'super').then((r) => { setRows(r); setPicked(new Set()); }).catch((e) => setError(e.message));
  };

  /** Delete one, the picked ones, or every company in the current results — after a confirmation. */
  const del = async (what: 'one' | 'picked' | 'all', c?: Company) => {
    const n = what === 'one' ? 1 : what === 'picked' ? picked.size : rows?.length ?? 0;
    const label = what === 'one' ? `«${c!.name}»` : what === 'picked' ? `${faN(n)} بیمه‌گزار انتخاب‌شده` : `همهٔ ${faN(n)} بیمه‌گزار ${q.trim() ? 'نتیجهٔ جستجو' : 'این کارگزاری'}`;
    if (!n) return;
    const warn = `${label} برای همیشه حذف شود؟\nبیمه‌نامه‌ها، رمز عبور و نمایندگان آن‌ها هم حذف می‌شوند و قابل بازگشت نیست.\nبیمه‌گزارانی که پروندهٔ خسارت دارند حذف نمی‌شوند.`;
    if (!window.confirm(warn)) return;
    if (what === 'all' && window.prompt(`برای تأیید، تعداد (${n}) را وارد کنید:`)?.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).trim() !== String(n)) return;
    setBusyDel(true); setError(''); setMsg('');
    try {
      const r = what === 'one' ? await client.del<{ deleted: number; skipped: { name: string; reason: string }[] }>(`/admin/policyholders/${c!.id}`, 'super')
        : await client.post<{ deleted: number; skipped: { name: string; reason: string }[] }>('/admin/policyholders/delete',
          what === 'picked' ? { ids: [...picked] } : { all: true, brokerTenantId: broker, q: q.trim() || undefined }, 'super');
      setMsg(`${faN(r.deleted)} بیمه‌گزار حذف شد.${r.skipped.length ? ` حذف نشد: ${r.skipped.map((x) => `«${x.name}» (${x.reason})`).join('، ')}` : ''}`);
      load();
    } catch (e: any) { setError(e.message); } finally { setBusyDel(false); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [broker]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(''); setMsg('');
    try { await fn(); if (ok) setMsg(ok); load(); } catch (e: any) { setError(e.message); }
  };

  const importFile = async (file: File, onProgress: (p: number, e: number | null) => void) => {
    setError(''); setMsg(''); setResult(null);
    const fd = new FormData(); fd.append('file', file); fd.append('brokerTenantId', broker); fd.append('insurerTenantId', insurer);
    const r = await client.upload<ImportResult>('/admin/policyholders/import', fd, 'super', onProgress);
    setResult(r); load();
  };

  const sendNumbers = (file: File, dryRun: boolean, onProgress?: (p: number, e: number | null) => void) => {
    const fd = new FormData(); fd.append('file', file); fd.append('brokerTenantId', broker); fd.append('insurerTenantId', insurer); fd.append('dryRun', dryRun ? '1' : '0');
    return client.upload<NumbersResult>('/admin/policyholders/import-numbers', fd, 'super', onProgress ?? (() => {}));
  };
  const previewNumbers = async (file: File, onProgress: (p: number, e: number | null) => void) => {
    setError(''); setMsg(''); setResult(null); setNumbers(null);
    setNumbers({ file, r: await sendNumbers(file, true, onProgress) });
  };
  const applyNumbers = async () => {
    if (!numbers) return;
    setApplying(true); setError('');
    try { setNumbers({ file: numbers.file, r: await sendNumbers(numbers.file, false) }); load(); } catch (e: any) { setError(e.message); } finally { setApplying(false); }
  };

  const resetPw = (c: Company) => act(async () => {
    if (!confirm(`رمز عبور «${c.name}» به رمز پیش‌فرض (Aa123456) برگردد؟ رمز فعلی دیگر کار نمی‌کند.`)) return;
    setCred(await client.post<Cred>(`/admin/policyholders/${c.id}/password`, {}, 'super'));
  });
  const addContract = (c: Company) => act(async () => {
    await client.post(`/admin/policyholders/${c.id}/contracts`, {
      line: nc.line, policyNumber: toAscii(nc.policyNumber.trim()), insurerTenantId: nc.insurerTenantId || insurer,
      startDate: jToIso(nc.start), endDate: jToIso(nc.end),
    }, 'super');
    setNc({ ...nc, policyNumber: '', start: '', end: '' });
  }, 'بیمه‌نامهٔ جدید افزوده شد');
  const toggleContract = (c: Company, k: Contract) => act(() => client.patch(`/admin/policyholders/${c.id}/contracts/${k.id}`, { isActive: !k.isActive }, 'super'));
  const saveCompany = () => editCo && act(async () => {
    await client.patch(`/admin/policyholders/${editCo.id}`, { name: editCo.name.trim(), code: toAscii(editCo.code.trim()), isActive: editCo.isActive }, 'super');
    setEditCo(null);
  }, 'مشخصات بیمه‌گزار ذخیره شد');
  const saveContract = (c: Company) => editK && act(async () => {
    const startDate = editK.start ? jToIso(editK.start) : null;
    const endDate = editK.end ? jToIso(editK.end) : null;
    if ((editK.start && !startDate) || (editK.end && !endDate)) throw new Error('تاریخ نامعتبر است (نمونه: ۱۴۰۵/۰۹/۰۱)');
    await client.patch(`/admin/policyholders/${c.id}/contracts/${editK.id}`, {
      line: editK.line, policyNumber: toAscii(editK.policyNumber.trim()), insurerTenantId: editK.insurerTenantId, startDate, endDate, isActive: editK.isActive,
    }, 'super');
    setEditK(null);
  }, 'بیمه‌نامه ذخیره شد');
  const createCompany = () => act(async () => {
    const startDate = newCo.start ? jToIso(newCo.start) : null;
    const endDate = newCo.end ? jToIso(newCo.end) : null;
    if ((newCo.start && !startDate) || (newCo.end && !endDate)) throw new Error('تاریخ نامعتبر است (نمونه: ۱۴۰۵/۰۹/۰۱)');
    await client.post<{ id: string }>('/admin/policyholders', {
      brokerTenantId: broker, name: newCo.name.trim(), code: toAscii(newCo.code.trim()),
      // optional first بیمه‌نامه
      ...(newCo.policyNumber.trim() ? { insurerTenantId: insurer, line: newCo.line, policyNumber: toAscii(newCo.policyNumber.trim()), startDate, endDate } : {}),
    }, 'super');
    setNewCo({ name: '', code: '', line: 'LIFE', policyNumber: '', start: '', end: '' });
  }, 'بیمه‌گزار افزوده شد — رمز عبور پیش‌فرض: Aa123456 (پس از ورود، خودش تغییر می‌دهد)');
  const brokerOpt = opts?.brokers.find((b) => b.id === broker);
  const reloadOpts = () => client.get<{ brokers: Opt[]; insurers: Opt[] }>('/admin/policyholders/options', 'super').then(setOpts).catch(() => {});
  const setManual = (on: boolean) => act(async () => { await client.post('/admin/policyholders/broker-settings', { brokerTenantId: broker, manualCompletion: on }, 'super'); await reloadOpts(); },
    on ? 'تکمیل دستی پرونده برای این کارگزاری باز شد' : 'تکمیل دستی پرونده برای این کارگزاری قفل شد');
  const setSpare = (on: boolean) => act(async () => { await client.post('/admin/policyholders/broker-settings', { brokerTenantId: broker, spareDesk: on }, 'super'); await reloadOpts(); },
    on ? 'میز کار مستقل برای این کارگزاری فعال شد' : 'میز کار مستقل برای این کارگزاری غیرفعال و پنهان شد');

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-extrabold">بیمه‌گزاران</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>ورود هر بیمه‌گزار با «کد بیمه‌گزار» و رمز عبور — بیمه‌نامه‌های عمر و حوادث هر سال</p>
        </div>
        <Link href="/admin" className="btn btn-ghost btn-sm">بازگشت به مدیریت سازمان‌ها</Link>
      </div>

      <div className="card p-4 space-y-3">
        <div className="grid sm:grid-cols-3 gap-3">
          <label className="text-sm">کارگزاری
            <select className="input mt-1" value={broker} onChange={(e) => setBroker(e.target.value)}>
              {opts?.brokers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="text-sm">بیمه‌گر بیمه‌نامه‌های واردشده
            <select className="input mt-1" value={insurer} onChange={(e) => setInsurer(e.target.value)}>
              {opts?.insurers.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
          </label>
          <div className="flex items-end">
            <UploadButton className="btn btn-primary w-full" accept=".xlsx" maxMB={10} disabled={!broker || !insurer}
              title="ورود بیمه‌نامه‌ها از اکسل" subtitle="خروجی بیمه‌نامه‌های عمر و حوادث (برگه‌های «عمر جاری» و «حوادث جاری»)"
              note="ستون‌ها: شماره بیمه نامه، بیمه گزار («نام کد ۱۲۳۴۵»)، تاریخ شروع، تاریخ پایان. ورود دوباره همان فایل چیزی را تکراری نمی‌سازد؛ برای سال بعد کافی است خروجی جدید را وارد کنید."
              onUpload={importFile}>ورود از اکسل (سالانه)</UploadButton>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <UploadButton className="btn btn-ghost btn-sm" accept=".xlsx" maxMB={10} disabled={!broker || !insurer}
            title="به‌روزرسانی شماره بیمه‌نامه‌ها" subtitle="هر برگه یک نوع بیمه‌نامه (مثلاً «عمر گروهی»)"
            note="فقط ستون‌های شماره بیمه نامه، بیمه گذار («نام کد ۱۲۳۴») و واحد صدور خوانده می‌شود؛ تاریخ‌ها و سرمایه‌ها تغییر نمی‌کنند. ابتدا پیش‌نمایش نشان داده می‌شود."
            onUpload={previewNumbers}>به‌روزرسانی شماره بیمه‌نامه‌ها از اکسل</UploadButton>
        </div>
        {numbers && (
          <div className={numbers.r.dryRun ? 'alert-warn space-y-2' : 'alert-success space-y-2'} style={numbers.r.dryRun ? { background: 'var(--warning-soft)', padding: 12, borderRadius: 10 } : undefined}>
            <div className="font-bold">{numbers.r.dryRun ? 'پیش‌نمایش (هنوز چیزی تغییر نکرده است)' : 'به‌روزرسانی انجام شد.'}</div>
            <div className="text-sm">
              {faN(numbers.r.rows)} ردیف — بیمه‌نامهٔ به‌روزشده: {faN(numbers.r.contractsUpdated)} — بیمه‌نامهٔ جدید: {faN(numbers.r.contractsCreated)} — بیمه‌گزار جدید: {faN(numbers.r.companiesCreated)} — نام اصلاح‌شده: {faN(numbers.r.companiesRenamed)}
              {!numbers.r.dryRun && <> — پرونده‌های منتقل‌شده به شمارهٔ جدید: {faN(numbers.r.casesMoved)}</>}
            </div>
            {numbers.r.changes.length > 0 && (
              <details open={numbers.r.dryRun}><summary className="cursor-pointer text-sm">تغییرات ({faN(numbers.r.changes.length)})</summary>
                <div className="overflow-auto mt-1" style={{ maxHeight: 320 }}>
                  <table className="table text-xs"><thead><tr><th>بیمه‌گزار</th><th>کد</th><th>شمارهٔ فعلی</th><th>شمارهٔ جدید</th><th>واحد صدور</th></tr></thead>
                    <tbody>{numbers.r.changes.map((c, i) => <tr key={i}><td>{c.company}{c.group ? ` (${c.group})` : ''}</td><td className="latin-digits">{c.code}</td><td className="latin-digits">{c.from ?? 'جدید'}</td><td className="latin-digits">{c.to}</td><td>{c.unit ?? '—'}</td></tr>)}</tbody>
                  </table>
                </div>
              </details>
            )}
            {numbers.r.leftAlone.length > 0 && (
              <details><summary className="cursor-pointer text-sm">بیمه‌نامه‌هایی که در فایل نبودند و دست نخوردند ({faN(numbers.r.leftAlone.length)})</summary>
                <ul className="text-xs mt-1 list-disc mr-4">{numbers.r.leftAlone.map((x, i) => <li key={i}>{x.company} — {x.number ?? '—'}</li>)}</ul>
              </details>
            )}
            {numbers.r.errors.length > 0 && (
              <details><summary className="cursor-pointer text-sm" style={{ color: 'var(--danger)' }}>{faN(numbers.r.errors.length)} ردیف خوانده نشد</summary>
                <ul className="text-xs mt-1 list-disc mr-4">{numbers.r.errors.map((e, i) => <li key={i}>{e.sheet}{e.row ? ` — ردیف ${faN(e.row)}` : ''}: {e.message}</li>)}</ul>
              </details>
            )}
            {numbers.r.credentials.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold">رمز عبور {faN(numbers.r.credentials.length)} بیمه‌گزار جدید ساخته شد؛ همین حالا فایل را ذخیره کنید.</span>
                <button className="btn btn-primary btn-sm" onClick={() => downloadCreds(numbers.r.credentials)}>دریافت فایل کد و رمز عبور</button>
              </div>
            )}
            <div className="flex gap-2">
              {numbers.r.dryRun && <button className="btn btn-primary btn-sm" disabled={applying} onClick={applyNumbers}>{applying ? 'در حال اعمال…' : 'اعمال تغییرات'}</button>}
              <button className="btn btn-ghost btn-sm" onClick={() => setNumbers(null)}>بستن</button>
            </div>
          </div>
        )}

        {result && (
          <div className="alert-success space-y-1">
            <div className="font-bold">ورود انجام شد.</div>
            <div className="text-sm">
              {result.sheets.map((s) => `${s.name} (${kindName(catalog, s.line)}): ${faN(s.rows)} ردیف`).join(' — ')}<br />
              بیمه‌گزار جدید: {faN(result.companiesCreated)} — به‌روزشده: {faN(result.companiesUpdated)} — بیمه‌نامهٔ جدید: {faN(result.contractsCreated)} — به‌روزشده: {faN(result.contractsUpdated)} — تکراری (بدون تغییر): {faN(result.contractsSkipped)}
            </div>
            {result.credentials.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap pt-1">
                <span className="text-sm font-bold">رمز عبور {faN(result.credentials.length)} بیمه‌گزار ساخته شد؛ همین حالا فایل را ذخیره کنید — دوباره نمایش داده نمی‌شود.</span>
                <button className="btn btn-primary btn-sm" onClick={() => downloadCreds(result.credentials)}>دریافت فایل کد و رمز عبور</button>
              </div>
            )}
            {result.errors.length > 0 && (
              <details><summary className="cursor-pointer text-sm" style={{ color: 'var(--danger)' }}>{faN(result.errors.length)} ردیف وارد نشد</summary>
                <ul className="text-xs mt-1 list-disc mr-4">{result.errors.map((e, i) => <li key={i}>{e.sheet}{e.row ? ` — ردیف ${faN(e.row)}` : ''}: {e.message}</li>)}</ul>
              </details>
            )}
          </div>
        )}
        {cred && (
          <div className="alert-success flex items-center gap-2 flex-wrap">
            <span>رمز عبور «{cred.name}» (کد <b className="latin-digits">{cred.code}</b>): <b className="latin-digits" style={{ direction: 'ltr', letterSpacing: '.06em' }}>{cred.password}</b></span>
            <button className="btn btn-ghost btn-sm" onClick={() => downloadCreds([cred], `login-${cred.code}.csv`)}>ذخیره</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setCred(null)}>بستن</button>
          </div>
        )}
        <ErrorBox message={error} />
        <Flash id={msg} text={msg} ok />
      </div>

      {/* Brokerage switches: manual completion, and the «broker» login of the بیمه‌گزار panel */}
      {brokerOpt && (
        <div className="card p-4 grid md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <div className="font-bold text-sm">تکمیل دستی پرونده</div>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>اگر باز باشد، کاربران «{brokerOpt.name}» از تب «ویرایش» هر پرونده می‌توانند همهٔ فیلدها (حتی وضعیت ستاد، شورای فنی و حوالهٔ پرداخت) را دستی پر کنند و پرونده را تا پرداخت ببندند. گردش کار سلسله‌مراتبی هم‌زمان کار می‌کند.</p>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={brokerOpt.manualCompletion !== false} onChange={(e) => setManual(e.target.checked)} />
              {brokerOpt.manualCompletion !== false ? 'باز است' : 'قفل است'}
            </label>
          </div>
          <div className="space-y-2">
            <div className="font-bold text-sm">میز کار مستقل</div>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>پرونده‌های خود «{brokerOpt.name}» بیرون از سلسله‌مراتب. غیرفعال که باشد از همه پنهان است و داده‌هایش می‌ماند. کاربرانش با دسترسی «کار با میز کار مستقل» تعیین می‌شوند.</p>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={!!brokerOpt.spareDesk} onChange={(e) => setSpare(e.target.checked)} />
              {brokerOpt.spareDesk ? 'فعال است' : 'غیرفعال است'}
            </label>
          </div>
        </div>
      )}

      <div className="card p-4 space-y-3">
        <div className="font-bold text-sm">افزودن بیمه‌گزار</div>
        <div className="grid sm:grid-cols-2 gap-2">
          <label className="text-sm">نام بیمه‌گزار جدید *<input className="input mt-1" value={newCo.name} onChange={(e) => setNewCo({ ...newCo, name: e.target.value })} /></label>
          <label className="text-sm">کد بیمه‌گزار *<input className="input mt-1 latin-digits" style={{ direction: 'ltr', textAlign: 'right' }} value={newCo.code} onChange={(e) => setNewCo({ ...newCo, code: e.target.value })} /></label>
        </div>
        <div className="grid sm:grid-cols-4 gap-2 items-end">
          <label className="text-xs">رشته (اختیاری)<select className="input mt-1" value={newCo.line} onChange={(e) => setNewCo({ ...newCo, line: e.target.value as Line })}>{catalog.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</select></label>
          <label className="text-xs">شماره بیمه‌نامه (اختیاری)<input className="input mt-1 latin-digits" style={{ direction: 'ltr', textAlign: 'right' }} value={newCo.policyNumber} onChange={(e) => setNewCo({ ...newCo, policyNumber: e.target.value })} /></label>
          <div className="text-xs">تاریخ شروع (اختیاری)<div className="mt-1"><JalaliDatePicker value={newCo.start} onChange={(v) => setNewCo({ ...newCo, start: v })} placeholder="شروع" /></div></div>
          <div className="text-xs">تاریخ پایان (اختیاری)<div className="mt-1"><JalaliDatePicker value={newCo.end} onChange={(v) => setNewCo({ ...newCo, end: v })} placeholder="پایان" /></div></div>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <button className="btn btn-primary btn-sm" disabled={newCo.name.trim().length < 2 || !newCo.code.trim()} onClick={createCompany}>افزودن بیمه‌گزار</button>
          <span className="text-xs" style={{ color: 'var(--muted)' }}>رمز عبور پیش‌فرض همهٔ بیمه‌گزاران «Aa123456» است؛ پس از ورود، در پنل خودشان تغییرش می‌دهند. شماره بیمه‌نامه و تاریخ‌ها را می‌توانید بعداً هم اضافه کنید.</span>
        </div>
      </div>

      <div className="card">
        <div className="p-4 flex gap-2 flex-wrap items-center border-b" style={{ borderColor: 'var(--border)' }}>
          <input className="input" style={{ maxWidth: 320 }} placeholder="جستجو: نام، کد بیمه‌گزار یا شماره بیمه‌نامه" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()} />
          <button className="btn btn-ghost btn-sm" onClick={load}>جستجو</button>
          {rows && <span className="text-sm mr-auto" style={{ color: 'var(--muted)' }}>{faN(rows.length)} بیمه‌گزار</span>}
          {picked.size > 0 && (
            <button className="btn btn-sm" style={{ background: 'var(--danger)', color: '#fff' }} disabled={busyDel} onClick={() => del('picked')}>حذف انتخاب‌شده‌ها ({faN(picked.size)})</button>
          )}
          {rows && rows.length > 0 && (
            <button className="btn btn-ghost btn-sm" style={{ color: 'var(--danger)' }} disabled={busyDel} onClick={() => del('all')}>{q.trim() ? `حذف همهٔ نتایج (${faN(rows.length)})` : `حذف همه (${faN(rows.length)})`}</button>
          )}
        </div>
        {!rows ? <div className="p-10 flex justify-center"><Spinner /></div> : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr>
                <th style={{ width: 40 }}><input type="checkbox" aria-label="انتخاب همه" checked={rows.length > 0 && rows.every((c) => picked.has(c.id))}
                  onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((c) => c.id)) : new Set())} /></th>
                {['کد بیمه‌گزار', 'نام بیمه‌گزار', 'رشته‌ها', 'بیمه‌نامهٔ جاری', 'ورود', ''].map((h) => <th key={h}>{h}</th>)}
              </tr></thead>
              <tbody>
                {rows.length === 0 ? <tr><td colSpan={7} className="text-center py-8" style={{ color: 'var(--muted)' }}>بیمه‌گزاری یافت نشد</td></tr> : rows.map((c) => {
                  const current = c.contracts.filter((k) => k.inForce);
                  return [
                    <tr key={c.id} style={{ opacity: c.isActive ? 1 : 0.55 }} className={picked.has(c.id) ? 'is-picked' : undefined}>
                      <td><input type="checkbox" aria-label={`انتخاب ${c.name}`} checked={picked.has(c.id)}
                        onChange={() => setPicked((cur) => { const n = new Set(cur); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })} /></td>
                      <td className="latin-digits">{c.code || '—'}</td>
                      <td className="font-semibold">{c.name}</td>
                      <td>{c.lines.length ? c.lines.map((l) => <span key={l} className={`badge ${l === 'LIFE' ? 'badge-success' : 'badge-warning'} ml-1`}>{kindName(catalog, l)}</span>) : '—'}</td>
                      <td className="text-xs">{current.length ? current.map((k) => `${k.lineLabel ?? ''} ${k.policyNumber ?? ''}`).join(' — ') : <span style={{ color: 'var(--danger)' }}>بیمه‌نامهٔ جاری ندارد</span>}</td>
                      <td className="text-xs">{!c.hasPassword ? <span className="badge badge-danger">ندارد</span> : c.mustChangePassword ? <span className="badge badge-warning">رمز پیش‌فرض</span> : <span className="badge badge-success">تغییر داده</span>}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="btn btn-ghost btn-sm" onClick={() => { setOpen(open === c.id ? null : c.id); setEditCo(null); setEditK(null); }}>{open === c.id ? 'بستن' : 'ویرایش / بیمه‌نامه‌ها'}</button>
                        <button className="btn btn-ghost btn-sm" disabled={!c.code} onClick={() => resetPw(c)}>رمز پیش‌فرض</button>
                        <button className="btn btn-ghost btn-sm" style={{ color: 'var(--danger)' }} disabled={busyDel} onClick={() => del('one', c)}>حذف</button>
                      </td>
                    </tr>,
                    open === c.id && (
                      <tr key={`${c.id}-x`}>
                        <td colSpan={7} style={{ background: 'var(--surface-2)' }}>
                          {/* The company itself: name, کد بیمه‌گزار (its login), active */}
                          {editCo?.id === c.id ? (
                            <div className="grid sm:grid-cols-[2fr_1fr_auto_auto_auto] gap-2 items-end mb-3">
                              <label className="text-xs">نام بیمه‌گزار<input className="input mt-1" value={editCo.name} onChange={(e) => setEditCo({ ...editCo, name: e.target.value })} /></label>
                              <label className="text-xs">کد بیمه‌گزار (نام کاربری ورود)<input className="input mt-1 latin-digits" style={{ direction: 'ltr', textAlign: 'right' }} value={editCo.code} onChange={(e) => setEditCo({ ...editCo, code: e.target.value })} /></label>
                              <label className="text-xs flex items-center gap-1.5 pb-2"><input type="checkbox" checked={editCo.isActive} onChange={(e) => setEditCo({ ...editCo, isActive: e.target.checked })} /> فعال</label>
                              <button className="btn btn-primary btn-sm" disabled={editCo.name.trim().length < 2} onClick={saveCompany}>ذخیره</button>
                              <button className="btn btn-ghost btn-sm" onClick={() => setEditCo(null)}>انصراف</button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2 flex-wrap mb-3 text-sm">
                              <b>{c.name}</b><span style={{ color: 'var(--muted)' }}>— کد بیمه‌گزار <span className="latin-digits">{c.code || '—'}</span>{c.isActive ? '' : ' — غیرفعال'}</span>
                              <button className="btn btn-ghost btn-sm" onClick={() => setEditCo({ id: c.id, name: c.name, code: c.code ?? '', isActive: c.isActive })}>ویرایش نام و کد</button>
                            </div>
                          )}
                          <table className="table" style={{ background: 'var(--surface)' }}>
                            <thead><tr>{['رشته', 'شماره بیمه‌نامه', 'بیمه‌گر', 'شروع', 'پایان', 'وضعیت', ''].map((h) => <th key={h}>{h}</th>)}</tr></thead>
                            <tbody>
                              {c.contracts.map((k) => editK?.id === k.id ? (
                                <tr key={k.id}>
                                  <td><select className="input" value={editK.line} onChange={(e) => setEditK({ ...editK, line: e.target.value as Line })}>{catalog.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</select></td>
                                  <td><input className="input latin-digits" style={{ direction: 'ltr', textAlign: 'right', minWidth: 110 }} value={editK.policyNumber} onChange={(e) => setEditK({ ...editK, policyNumber: e.target.value })} /></td>
                                  <td><select className="input" value={editK.insurerTenantId} onChange={(e) => setEditK({ ...editK, insurerTenantId: e.target.value })}>{opts?.insurers.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></td>
                                  <td style={{ minWidth: 150 }}><JalaliDatePicker value={editK.start} onChange={(v) => setEditK({ ...editK, start: v })} placeholder="شروع" /></td>
                                  <td style={{ minWidth: 150 }}><JalaliDatePicker value={editK.end} onChange={(v) => setEditK({ ...editK, end: v })} placeholder="پایان" /></td>
                                  <td><label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={editK.isActive} onChange={(e) => setEditK({ ...editK, isActive: e.target.checked })} /> فعال</label></td>
                                  <td style={{ whiteSpace: 'nowrap' }}>
                                    <button className="btn btn-primary btn-sm" disabled={!editK.policyNumber.trim()} onClick={() => saveContract(c)}>ذخیره</button>
                                    <button className="btn btn-ghost btn-sm" onClick={() => setEditK(null)}>انصراف</button>
                                  </td>
                                </tr>
                              ) : (
                                <tr key={k.id} style={{ opacity: k.isActive ? 1 : 0.5 }}>
                                  <td>{k.lineLabel ?? '—'}</td><td className="latin-digits">{k.policyNumber ?? '—'}</td><td>{k.insurerName}</td>
                                  <td>{k.startDate ?? '—'}</td><td>{k.endDate ?? '—'}</td>
                                  <td>{!k.isActive ? 'غیرفعال' : k.inForce ? <span className="badge badge-success">جاری</span> : 'خارج از دوره'}</td>
                                  <td style={{ whiteSpace: 'nowrap' }}>
                                    <button className="btn btn-ghost btn-sm" onClick={() => setEditK({ id: k.id, line: k.line ?? 'LIFE', policyNumber: k.policyNumber ?? '', insurerTenantId: k.insurerTenantId, start: k.startDate ?? '', end: k.endDate ?? '', isActive: k.isActive })}>ویرایش</button>
                                    <button className="btn btn-ghost btn-sm" onClick={() => toggleContract(c, k)}>{k.isActive ? 'غیرفعال‌سازی' : 'فعال‌سازی'}</button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <div className="grid sm:grid-cols-6 gap-2 items-end mt-3">
                            <label className="text-xs">رشته<select className="input mt-1" value={nc.line} onChange={(e) => setNc({ ...nc, line: e.target.value as Line })}>{catalog.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</select></label>
                            <label className="text-xs">شماره بیمه‌نامهٔ جدید<input className="input mt-1 latin-digits" style={{ direction: 'ltr', textAlign: 'right' }} value={nc.policyNumber} onChange={(e) => setNc({ ...nc, policyNumber: e.target.value })} /></label>
                            <label className="text-xs">بیمه‌گر<select className="input mt-1" value={nc.insurerTenantId || insurer} onChange={(e) => setNc({ ...nc, insurerTenantId: e.target.value })}>{opts?.insurers.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
                            <div className="text-xs">تاریخ شروع<div className="mt-1"><JalaliDatePicker value={nc.start} onChange={(v) => setNc({ ...nc, start: v })} placeholder="شروع" /></div></div>
                            <div className="text-xs">تاریخ پایان<div className="mt-1"><JalaliDatePicker value={nc.end} onChange={(v) => setNc({ ...nc, end: v })} placeholder="پایان" /></div></div>
                            <button className="btn btn-primary btn-sm" disabled={!nc.policyNumber.trim()} onClick={() => addContract(c)}>افزودن بیمه‌نامهٔ سال جدید</button>
                          </div>
                        </td>
                      </tr>
                    ),
                  ];
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
