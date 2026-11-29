import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { AuditService } from '../../common/audit/audit.service';
import { HashService } from '../../common/crypto/hash.service';
import { fromJalali, toAsciiDigits, toJalali } from '../../common/jalali/jalali.util';
import { PrismaService } from '../../common/prisma/prisma.service';
import { allKinds, isKind, kindLabel } from '../../common/kinds';
import { getContext } from '../../common/tenant/tenant-context';

/** Who made a change, for the audit: Super Admin, or the brokerage's own admin (panel 2 «بیمه‌گزاران»). */
const by = () => (getContext()?.actorType === 'SUPER_ADMIN' ? 'super' : 'org');


/** Arabic ي/ك → Persian ی/ک, ZWNJ/extra spaces folded — the export uses Arabic letters. */
const fa = (s: string) => s.replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/‌/g, ' ').replace(/\s+/g, ' ').trim();
/** A name typed by hand: Persian letters, but keep its half-spaces (ZWNJ). */
const faName = (s: string) => s.replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[ \t]+/g, ' ').trim();
/** "نيرو صنعت سرچشمه کد 7096232" → name + کد بیمه‌گزار. */
const NAME_CODE = /^(.*?)\s*کد\s*[:：]?\s*([0-9۰-۹]+)\s*$/;
/** Every new بیمه‌گزار login starts with this password; the panel asks them to change it. */
export const DEFAULT_POLICYHOLDER_PASSWORD = 'Aa123456';

/** «شرکت …»: every company name starts with the word (unless it already does). */
export const withCompanyWord = (n: string) => (/^شرکت(\s|$)/.test(n.trim()) ? n.trim() : `شرکت ${n.trim()}`);

export interface NumbersResult {
  dryRun: boolean; rows: number; companiesCreated: number; companiesRenamed: number; contractsUpdated: number; contractsCreated: number; casesMoved: number;
  changes: { company: string; code: string; from: string | null; to: string; unit: string | null; group: string | null }[];
  leftAlone: { company: string; code: string; number: string | null }[];
  errors: { sheet: string; row: number; message: string }[];
  credentials: { code: string; name: string; password: string }[];
}

export interface ImportResult {
  sheets: { name: string; line: string; rows: number }[];
  companiesCreated: number;
  companiesUpdated: number;
  contractsCreated: number;
  contractsUpdated: number;
  contractsSkipped: number;
  errors: { sheet: string; row: number; message: string }[];
  /** Passwords generated in this import (companies that had none) — shown once, never stored in clear. */
  credentials: { code: string; name: string; password: string }[];
}

/**
 * Super-admin side of بیمه‌گزار companies: the list across brokerages, the yearly policy import from
 * the insurer's Excel export (sheets «عمر جاری» / «حوادث جاری»), panel passwords and policy years.
 */
@Injectable()
export class PolicyholdersAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hash: HashService,
    private readonly audit: AuditService,
  ) {}

  private db() {
    return this.prisma.unscoped();
  }

  /** Brokerages (that own companies) and insurers, for the page's pickers. */
  async options() {
    const tenants = await this.db().tenant.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true, kind: true } });
    const flags = await this.db().tenant.findMany({ where: { kind: 'BROKER' }, select: { id: true, manualCompletion: true, spareDeskEnabled: true } });
    const f = new Map(flags.map((x) => [x.id, x]));
    return {
      brokers: tenants.filter((t) => t.kind === 'BROKER').map((t) => ({ ...t, manualCompletion: f.get(t.id)?.manualCompletion ?? true, spareDesk: !!f.get(t.id)?.spareDeskEnabled })),
      insurers: tenants.filter((t) => t.kind === 'INSURER'),
    };
  }

  /**
   * Per-brokerage switches: «تکمیل دستی پرونده» (staff may complete a case by hand from «ویرایش») and
   * «میز کار مستقل».
   */
  async brokerSettings(brokerTenantId: string, input: { manualCompletion?: boolean; spareDesk?: boolean }) {
    const t = await this.db().tenant.findUnique({ where: { id: brokerTenantId }, select: { kind: true } });
    if (t?.kind !== 'BROKER') throw new BadRequestException('کارگزاری نامعتبر است');
    await this.db().tenant.update({
      where: { id: brokerTenantId },
      data: {
        ...(input.manualCompletion !== undefined ? { manualCompletion: input.manualCompletion } : {}),
        ...(input.spareDesk !== undefined ? { spareDeskEnabled: input.spareDesk } : {}),
      },
    });
    await this.audit.record({
      action: AuditAction.EDIT, tenantId: brokerTenantId, targetType: 'BrokerPanelSettings',
      metadata: { manualCompletion: input.manualCompletion, spareDesk: input.spareDesk, by: by() },
    });
    return { ok: true };
  }

  async list(brokerTenantId?: string, q?: string) {
    const term = fa(toAsciiDigits(q ?? ''));
    const rows = await this.db().policyholderCompany.findMany({
      where: {
        ...(brokerTenantId ? { tenantId: brokerTenantId } : {}),
        ...(term ? { OR: [{ name: { contains: term, mode: 'insensitive' } }, { code: { contains: term } }, { contracts: { some: { policyNumber: term } } }] } : {}),
      },
      orderBy: { name: 'asc' },
      include: { contracts: { orderBy: [{ startDate: 'desc' }, { line: 'asc' }] } },
      take: 1000,
    });
    const tIds = [...new Set([...rows.map((r) => r.tenantId), ...rows.flatMap((r) => r.contracts.map((c) => c.insurerTenantId))])];
    const tenants = tIds.length ? await this.db().tenant.findMany({ where: { id: { in: tIds } }, select: { id: true, name: true } }) : [];
    const tName = new Map(tenants.map((t) => [t.id, t.name]));
    const now = new Date();
    return rows.map((r) => ({
      id: r.id, name: r.name, code: r.code, isActive: r.isActive, brokerTenantId: r.tenantId, brokerName: tName.get(r.tenantId) ?? '—',
      hasPassword: !!r.passwordHash, mustChangePassword: r.mustChangePassword, passwordSetAt: r.passwordSetAt ? toJalali(r.passwordSetAt) : null,
      lines: [...new Set(r.contracts.filter((c) => c.isActive && c.line).map((c) => c.line as string))],
      contracts: r.contracts.map((c) => ({
        id: c.id, line: c.line, lineLabel: c.line ? kindLabel(c.line) : null, policyNumber: c.policyNumber,
        startIso: c.startDate?.toISOString() ?? null, endIso: c.endDate?.toISOString() ?? null,
        insurerTenantId: c.insurerTenantId, insurerName: tName.get(c.insurerTenantId) ?? '—',
        startDate: c.startDate ? toJalali(c.startDate, false) : null, endDate: c.endDate ? toJalali(c.endDate, false) : null,
        isActive: c.isActive, inForce: c.isActive && (!c.startDate || c.startDate <= now) && (!c.endDate || c.endDate >= now),
      })),
    }));
  }

  async create(input: { brokerTenantId: string; name: string; code: string; insurerTenantId?: string; line?: string; policyNumber?: string; startDate?: string | null; endDate?: string | null }) {
    const broker = await this.db().tenant.findUnique({ where: { id: input.brokerTenantId }, select: { kind: true } });
    if (broker?.kind !== 'BROKER') throw new BadRequestException('کارگزاری نامعتبر است');
    const code = toAsciiDigits(input.code).trim();
    if (await this.db().policyholderCompany.findFirst({ where: { tenantId: input.brokerTenantId, code } })) throw new BadRequestException('این کد بیمه‌گزار قبلاً ثبت شده است');
    const c = await this.db().policyholderCompany.create({
      data: { tenantId: input.brokerTenantId, name: faName(input.name), code, passwordHash: await this.hash.hashPassword(DEFAULT_POLICYHOLDER_PASSWORD), passwordSetAt: new Date(), mustChangePassword: true },
      select: { id: true },
    });
    // Optional first بیمه‌نامه (number / dates may be added later).
    if (input.policyNumber?.trim() && input.insurerTenantId) {
      await this.addContract(c.id, { insurerTenantId: input.insurerTenantId, line: input.line ?? 'LIFE', policyNumber: input.policyNumber, startDate: input.startDate, endDate: input.endDate });
    }
    await this.audit.record({ action: AuditAction.CREATE, tenantId: input.brokerTenantId, targetType: 'PolicyholderCompany', targetId: c.id, metadata: { code, by: by() } });
    return c;
  }

  async update(id: string, input: { name?: string; code?: string; isActive?: boolean }) {
    const co = await this.company(id);
    const code = input.code !== undefined ? toAsciiDigits(input.code).trim() : undefined;
    if (code && code !== co.code && (await this.db().policyholderCompany.findFirst({ where: { tenantId: co.tenantId, code } }))) {
      throw new BadRequestException('این کد بیمه‌گزار قبلاً ثبت شده است');
    }
    await this.db().policyholderCompany.update({
      where: { id },
      data: { ...(input.name ? { name: faName(input.name) } : {}), ...(code !== undefined ? { code: code || null } : {}), ...(input.isActive !== undefined ? { isActive: input.isActive } : {}) },
    });
    await this.audit.record({ action: AuditAction.EDIT, tenantId: co.tenantId, targetType: 'PolicyholderCompany', targetId: id, metadata: { ...input, by: by() } });
    return { ok: true };
  }

  /** Set (or generate) the panel password of a company. The new password is returned once. */
  async setPassword(id: string, password?: string) {
    const co = await this.company(id);
    if (!co.code) throw new BadRequestException('ابتدا کد بیمه‌گزار را ثبت کنید');
    const pw = password?.trim() || DEFAULT_POLICYHOLDER_PASSWORD;
    if (pw.length < 8) throw new BadRequestException('رمز عبور باید دست‌کم ۸ نویسه باشد');
    await this.db().policyholderCompany.update({ where: { id }, data: { passwordHash: await this.hash.hashPassword(pw), passwordSetAt: new Date(), mustChangePassword: pw === DEFAULT_POLICYHOLDER_PASSWORD } });
    await this.audit.record({ action: AuditAction.EDIT, tenantId: co.tenantId, targetType: 'PolicyholderPassword', targetId: id, metadata: { by: by() } });
    return { code: co.code, name: co.name, password: pw };
  }

  /** Add a policy year (a new بیمه‌نامه number, usually issued yearly by the insurer). */
  async addContract(id: string, input: { insurerTenantId: string; line: string; policyNumber: string; startDate?: string | null; endDate?: string | null }) {
    if (!isKind(input.line)) throw new BadRequestException('نوع بیمه‌نامه نامعتبر است');
    const co = await this.company(id);
    await this.assertInsurer(input.insurerTenantId);
    await this.ensurePartnership(co.tenantId, input.insurerTenantId);
    const startDate = input.startDate ? new Date(input.startDate) : null;
    const endDate = input.endDate ? new Date(input.endDate) : null;
    if (!startDate || !endDate) throw new BadRequestException('بازهٔ بیمه‌نامه را مشخص کنید: تاریخ شروع و تاریخ پایان');
    if (endDate < startDate) throw new BadRequestException('تاریخ پایان قبل از تاریخ شروع است');
    const c = await this.db().policyholderContract.create({
      data: { companyId: id, insurerTenantId: input.insurerTenantId, line: input.line, policyNumber: toAsciiDigits(input.policyNumber).trim(), startDate, endDate },
      select: { id: true },
    });
    await this.audit.record({ action: AuditAction.CREATE, tenantId: co.tenantId, targetType: 'PolicyholderContract', targetId: c.id, metadata: { companyId: id, line: input.line, by: by() } });
    return c;
  }

  /**
   * Permanently delete بیمه‌گزار companies with their بیمه‌نامه‌ها, panel login and representative
   * accounts. A company that still has claims is skipped (its claims must keep their company) — the
   * reason comes back so the page can say which ones and why.
   */
  async remove(ids: string[]): Promise<{ deleted: number; skipped: { id: string; name: string; reason: string }[] }> {
    const db = this.db();
    const companies = await db.policyholderCompany.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true, tenantId: true } });
    const skipped: { id: string; name: string; reason: string }[] = [];
    let deleted = 0;
    for (const co of companies) {
      const accounts = (await db.customerAccount.findMany({ where: { companyId: co.id }, select: { id: true } })).map((a) => a.id);
      const claims = await db.claim.count({ where: { OR: [{ policyholderCompanyId: co.id }, ...(accounts.length ? [{ policyHolderId: { in: accounts } }] : [])] } });
      if (claims) { skipped.push({ id: co.id, name: co.name, reason: `${claims.toLocaleString('fa-IR')} پروندهٔ خسارت دارد` }); continue; }
      await db.$transaction([
        db.notification.deleteMany({ where: { recipientId: { in: accounts } } }),
        db.inquiryMessage.deleteMany({ where: { companyId: co.id } }),
        db.customerAccount.deleteMany({ where: { id: { in: accounts } } }),
        db.policyholderContract.deleteMany({ where: { companyId: co.id } }),
        db.spareCase.updateMany({ where: { sharedCompanyId: co.id }, data: { sharedCompanyId: null, sharedAt: null } }), // the case itself stays
        db.policyholderCompany.updateMany({ where: { parentId: co.id }, data: { parentId: null } }),
        db.policyholderCompany.delete({ where: { id: co.id } }),
      ]);
      await this.audit.record({ action: AuditAction.DELETE, tenantId: co.tenantId, targetType: 'PolicyholderCompany', targetId: co.id, metadata: { name: co.name, by: by() } });
      deleted++;
    }
    return { deleted, skipped };
  }

  /** «حذف همه»: every company of a brokerage that matches the page's search (empty search = all). */
  async removeMatching(brokerTenantId: string, q?: string) {
    const ids = (await this.list(brokerTenantId, q)).map((c) => c.id);
    return this.remove(ids);
  }

  /** Edit a بیمه‌نامه: number, line, insurer, dates or active state (only the fields sent change). */
  async updateContract(id: string, contractId: string, input: {
    isActive?: boolean; line?: string; policyNumber?: string; insurerTenantId?: string; startDate?: string | null; endDate?: string | null;
  }) {
    const co = await this.company(id);
    const c = await this.db().policyholderContract.findFirst({ where: { id: contractId, companyId: id } });
    if (!c) throw new NotFoundException('بیمه‌نامه یافت نشد');
    if (input.insurerTenantId && input.insurerTenantId !== c.insurerTenantId) {
      await this.assertInsurer(input.insurerTenantId);
      await this.ensurePartnership(co.tenantId, input.insurerTenantId);
    }
    const startDate = input.startDate !== undefined ? (input.startDate ? new Date(input.startDate) : null) : c.startDate;
    const endDate = input.endDate !== undefined ? (input.endDate ? new Date(input.endDate) : null) : c.endDate;
    if ((input.startDate !== undefined || input.endDate !== undefined) && (!startDate || !endDate)) throw new BadRequestException('بازهٔ بیمه‌نامه را مشخص کنید: تاریخ شروع و تاریخ پایان');
    if (startDate && endDate && endDate < startDate) throw new BadRequestException('تاریخ پایان قبل از تاریخ شروع است');
    const number = input.policyNumber !== undefined ? toAsciiDigits(input.policyNumber).trim() : undefined;
    if (number === '') throw new BadRequestException('شماره بیمه‌نامه الزامی است');
    await this.db().policyholderContract.update({
      where: { id: contractId },
      data: {
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.line && isKind(input.line) ? { line: input.line } : {}),
        ...(number !== undefined ? { policyNumber: number } : {}),
        ...(input.insurerTenantId ? { insurerTenantId: input.insurerTenantId } : {}),
        startDate, endDate,
      },
    });
    await this.audit.record({ action: AuditAction.EDIT, tenantId: co.tenantId, targetType: 'PolicyholderContract', targetId: contractId, metadata: { ...input, by: by() } });
    return { ok: true };
  }

  /**
   * Import the insurer's yearly policy export. Each sheet is one line («عمر…» → عمر, «حوادث…» → حوادث);
   * columns: شماره بیمه‌نامه، بیمه‌گزار («نام کد ۱۲۳۴»)، تاریخ شروع، تاریخ پایان. A company is matched
   * by its کد بیمه‌گزار (then by exact name), so one company gets one login across both sheets; each
   * (line, number, start date) becomes one policy year. Safe to re-run: existing rows are skipped.
   */
  async importExcel(buffer: Buffer, brokerTenantId: string, insurerTenantId: string): Promise<ImportResult> {
    const broker = await this.db().tenant.findUnique({ where: { id: brokerTenantId }, select: { kind: true } });
    if (broker?.kind !== 'BROKER') throw new BadRequestException('کارگزاری نامعتبر است');
    await this.assertInsurer(insurerTenantId);
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buffer as any); } catch { throw new BadRequestException('فایل اکسل خوانده نشد؛ قالب XLSX لازم است'); }

    const out: ImportResult = { sheets: [], companiesCreated: 0, companiesUpdated: 0, contractsCreated: 0, contractsUpdated: 0, contractsSkipped: 0, errors: [], credentials: [] };
    type Row = { sheet: string; row: number; line: string; policyNumber: string; name: string; code: string; start: Date | null; end: Date | null };
    const rows: Row[] = [];

    wb.eachSheet((ws) => {
      const title = fa(ws.name);
      // The sheet's name says the نوع بیمه‌نامه: the catalog's longest matching name wins («عمر مانده بدهکار» also contains «عمر»).
      // A kind also answers to its name without «گروهی» and to what its parentheses say («عمر» → عمر گروهی,
      // «عمر مانده بدهکار» → عمر انفرادی (مانده بدهکار)).
      const norm = (x: string) => x.replace(/‌/g, ' ').replace(/\s+/g, ' ').trim();
      const names = allKinds().flatMap((k) => {
        const l = norm(k.label);
        const inner = l.match(/\(([^)]+)\)/)?.[1]?.trim();
        const bare = norm(l.replace(/\([^)]*\)/g, ''));
        return [l, bare.replace(/ گروهی$/, ''), ...(inner ? [inner, `${bare.split(' ')[0]} ${inner}`] : [])].filter(Boolean).map((n) => ({ n, code: k.code }));
      }).sort((x, y) => y.n.length - x.n.length);
      const line = names.find((x) => norm(title).includes(x.n))?.code ?? null;
      if (!line) { out.errors.push({ sheet: ws.name, row: 0, message: `نام برگه باید نوع بیمه‌نامه را داشته باشد (${allKinds().map((k) => k.label).join('، ')})؛ این برگه وارد نشد` }); return; }
      // Header row: the first row that names the policy-number column.
      let header = 0; const col: Record<string, number> = {};
      for (let r = 1; r <= Math.min(10, ws.rowCount) && !header; r++) {
        ws.getRow(r).eachCell((cell, c) => {
          const h = fa(this.text(cell.value)).replace(/\s/g, '');
          if (h.includes('شمارهبیمهنامه')) { col.number = c; header = r; }
          else if (h.includes('بیمهگذار') || h.includes('بیمهگزار')) col.holder = c;
          else if (h.includes('تاریخشروع')) col.start = c;
          else if (h.includes('تاریخپایان')) col.end = c;
        });
      }
      if (!header || !col.holder) { out.errors.push({ sheet: ws.name, row: 0, message: 'ستون‌های «شماره بیمه نامه» و «بیمه گزار» پیدا نشد' }); return; }
      let count = 0;
      for (let r = header + 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const num = toAsciiDigits(this.text(row.getCell(col.number).value)).trim();
        const holder = fa(this.text(row.getCell(col.holder).value));
        if (!num && !holder) continue;
        const m = holder.match(NAME_CODE);
        if (!num || !m) { out.errors.push({ sheet: ws.name, row: r, message: !num ? 'شماره بیمه‌نامه خالی است' : `کد بیمه‌گزار در «${holder}» پیدا نشد` }); continue; }
        const start = col.start ? this.date(row.getCell(col.start).value) : null;
        const end = col.end ? this.date(row.getCell(col.end).value) : null;
        rows.push({ sheet: ws.name, row: r, line, policyNumber: num, name: m[1].trim(), code: toAsciiDigits(m[2]), start, end });
        count++;
      }
      out.sheets.push({ name: ws.name, line, rows: count });
    });
    if (!rows.length) throw new BadRequestException(out.errors[0]?.message ?? 'هیچ ردیفی برای ورود پیدا نشد');

    await this.ensurePartnership(brokerTenantId, insurerTenantId);
    const db = this.db();
    const byCode = new Map<string, { id: string; name: string; hasPassword: boolean }>();
    for (const r of rows) {
      let co = byCode.get(r.code);
      if (!co) {
        const found = (await db.policyholderCompany.findFirst({ where: { tenantId: brokerTenantId, code: r.code } }))
          ?? (await db.policyholderCompany.findFirst({ where: { tenantId: brokerTenantId, code: null, name: r.name } }));
        if (found) {
          if (found.code !== r.code || found.name !== r.name) {
            await db.policyholderCompany.update({ where: { id: found.id }, data: { code: r.code, name: r.name } });
            out.companiesUpdated++;
          }
          co = { id: found.id, name: r.name, hasPassword: !!found.passwordHash };
        } else {
          const created = await db.policyholderCompany.create({ data: { tenantId: brokerTenantId, name: r.name, code: r.code }, select: { id: true } });
          out.companiesCreated++;
          co = { id: created.id, name: r.name, hasPassword: false };
        }
        if (!co.hasPassword) {
          const password = DEFAULT_POLICYHOLDER_PASSWORD;
          await db.policyholderCompany.update({ where: { id: co.id }, data: { passwordHash: await this.hash.hashPassword(password), passwordSetAt: new Date(), mustChangePassword: true } });
          out.credentials.push({ code: r.code, name: r.name, password });
          co.hasPassword = true;
        }
        byCode.set(r.code, co);
      }
      const existing = await db.policyholderContract.findFirst({ where: { companyId: co.id, line: r.line, policyNumber: r.policyNumber, startDate: r.start } });
      if (existing) {
        if ((existing.endDate?.getTime() ?? null) !== (r.end?.getTime() ?? null) || existing.insurerTenantId !== insurerTenantId || !existing.isActive) {
          await db.policyholderContract.update({ where: { id: existing.id }, data: { endDate: r.end, insurerTenantId, isActive: true } });
          out.contractsUpdated++;
        } else out.contractsSkipped++;
        continue;
      }
      await db.policyholderContract.create({ data: { companyId: co.id, insurerTenantId, line: r.line, policyNumber: r.policyNumber, startDate: r.start, endDate: r.end } });
      out.contractsCreated++;
    }
    await this.audit.record({
      action: AuditAction.CREATE, tenantId: brokerTenantId, targetType: 'PolicyholderImport',
      metadata: { insurerTenantId, rows: rows.length, companiesCreated: out.companiesCreated, contractsCreated: out.contractsCreated, errors: out.errors.length },
    });
    return out;
  }

  /**
   * «به‌روزرسانی شماره بیمه‌نامه‌ها» from the insurer's list: only شماره بیمه نامه، بیمه گزار («نام کد ۱۲۳۴»،
   * with an optional «(گروه)») and واحد صدور are read — dates and capitals in the file are ignored and stay
   * as they are. Each company's بیمه‌نامه‌های this line are paired with its rows (by period, then by number)
   * and take the new number and واحد صدور; cases filed under an old number follow it. The company's name
   * becomes «شرکت …». A company not yet here is created (default password). `dryRun` changes nothing.
   */
  async updateNumbersExcel(buffer: Buffer, brokerTenantId: string, insurerTenantId: string, dryRun: boolean): Promise<NumbersResult> {
    const broker = await this.db().tenant.findUnique({ where: { id: brokerTenantId }, select: { kind: true } });
    if (broker?.kind !== 'BROKER') throw new BadRequestException('کارگزاری نامعتبر است');
    await this.assertInsurer(insurerTenantId);
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buffer as any); } catch { throw new BadRequestException('فایل اکسل خوانده نشد؛ قالب XLSX لازم است'); }
    const out: NumbersResult = { dryRun, rows: 0, companiesCreated: 0, companiesRenamed: 0, contractsUpdated: 0, contractsCreated: 0, casesMoved: 0, changes: [], leftAlone: [], errors: [], credentials: [] };
    type Row = { sheet: string; row: number; line: string; number: string; name: string; code: string; group: string | null; unit: string | null; md: string };
    const rows: Row[] = [];
    wb.eachSheet((ws) => {
      const line = this.lineOfSheet(ws.name);
      if (!line) { out.errors.push({ sheet: ws.name, row: 0, message: `نام برگه باید نوع بیمه‌نامه را داشته باشد (${allKinds().map((k) => k.label).join('، ')})؛ این برگه وارد نشد` }); return; }
      let header = 0; const col: Record<string, number> = {};
      for (let r = 1; r <= Math.min(10, ws.rowCount) && !header; r++) {
        ws.getRow(r).eachCell((cell, c) => {
          const h = fa(this.text(cell.value)).replace(/\s/g, '');
          if (h.includes('شمارهبیمهنامه')) { col.number = c; header = r; }
          else if (h.includes('بیمهگذار') || h.includes('بیمهگزار')) col.holder = c;
          else if (h.includes('واحدصدور')) col.unit = c;
          else if (h.includes('تاریخشروع')) col.start = c; // only to pair a row with its بیمه‌نامه, never written
        });
      }
      if (!header || !col.holder) { out.errors.push({ sheet: ws.name, row: 0, message: 'ستون‌های «شماره بیمه نامه» و «بیمه گزار» پیدا نشد' }); return; }
      for (let r = header + 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const num = toAsciiDigits(this.text(row.getCell(col.number).value)).trim();
        const holder = fa(this.text(row.getCell(col.holder).value));
        if (!num && !holder) continue;
        const m = holder.match(/^(.*?)\s*کد\s*[:：]?\s*([0-9۰-۹]+)\s*(?:\((.+)\))?\s*$/);
        if (!num || !m) { out.errors.push({ sheet: ws.name, row: r, message: !num ? 'شماره بیمه‌نامه خالی است' : `کد بیمه‌گزار در «${holder}» پیدا نشد` }); continue; }
        const unit = col.unit ? fa(this.text(row.getCell(col.unit).value)) || null : null;
        const start = col.start ? toAsciiDigits(this.text(row.getCell(col.start).value)).trim() : '';
        rows.push({ sheet: ws.name, row: r, line, number: num, name: m[1].trim(), code: toAsciiDigits(m[2]), group: m[3]?.trim() || null, unit, md: start.slice(5) });
      }
    });
    out.rows = rows.length;
    if (!rows.length) throw new BadRequestException(out.errors[0]?.message ?? 'هیچ ردیفی برای ورود پیدا نشد');

    const db = this.db();
    const byNum = (a: string | null, b: string | null) => (a ?? '').localeCompare(b ?? '', 'en', { numeric: true });
    const groups = new Map<string, Row[]>();
    for (const r of rows) groups.set(`${r.code}|${r.line}`, [...(groups.get(`${r.code}|${r.line}`) ?? []), r]);
    if (!dryRun) await this.ensurePartnership(brokerTenantId, insurerTenantId);
    for (const list of groups.values()) {
      const first = list[0];
      const name = withCompanyWord(first.name);
      let co = await db.policyholderCompany.findFirst({ where: { tenantId: brokerTenantId, code: first.code } });
      if (!co) {
        out.companiesCreated++;
        if (!dryRun) {
          co = await db.policyholderCompany.create({ data: { tenantId: brokerTenantId, name, code: first.code, passwordHash: await this.hash.hashPassword(DEFAULT_POLICYHOLDER_PASSWORD), passwordSetAt: new Date(), mustChangePassword: true } });
          out.credentials.push({ code: first.code, name, password: DEFAULT_POLICYHOLDER_PASSWORD });
        }
      } else if (co.name !== name) {
        out.companiesRenamed++;
        if (!dryRun) await db.policyholderCompany.update({ where: { id: co.id }, data: { name } });
      }
      const current = co ? await db.policyholderContract.findMany({ where: { companyId: co.id, line: first.line, isActive: true } }) : [];
      // Pair: the same month/day of the period first, then by number.
      const md = (d: Date | null) => (d ? toJalali(new Date(d.getTime() + 12 * 3600_000), false).slice(5) : '');
      const pool = [...current].sort((a, b) => md(a.startDate).localeCompare(md(b.startDate)) || byNum(a.policyNumber, b.policyNumber));
      const wanted = [...list].sort((a, b) => a.md.localeCompare(b.md) || byNum(a.number, b.number));
      const pairs: [Row, (typeof current)[number] | null][] = [];
      for (const r of wanted.filter((x) => pool.some((k) => k.policyNumber === x.number))) pairs.push([r, pool.splice(pool.findIndex((k) => k.policyNumber === r.number), 1)[0]]);
      for (const r of wanted.filter((x) => !pairs.some(([p]) => p === x))) {
        const i = pool.findIndex((k) => md(k.startDate) === r.md);
        pairs.push([r, i >= 0 ? pool.splice(i, 1)[0] : pool.shift() ?? null]);
      }
      const template = [...current].sort((a, b) => (b.startDate?.getTime() ?? 0) - (a.startDate?.getTime() ?? 0))[0];
      for (const [r, k] of pairs) {
        const note = r.group ? `گروه: ${r.group}` : null;
        if (k) {
          if (k.policyNumber === r.number && k.issuingUnit === r.unit && (k.note ?? null) === (note ?? k.note ?? null)) continue;
          out.contractsUpdated++;
          out.changes.push({ company: name, code: r.code, from: k.policyNumber, to: r.number, unit: r.unit, group: r.group });
          if (!dryRun) {
            await db.policyholderContract.update({ where: { id: k.id }, data: { policyNumber: r.number, issuingUnit: r.unit, ...(note ? { note } : {}) } });
            if (k.policyNumber && k.policyNumber !== r.number) {
              // Cases filed under the old number follow it (a case with no line only when no other line uses that number).
              const otherLine = await db.policyholderContract.count({ where: { companyId: co!.id, policyNumber: k.policyNumber, line: { not: first.line } } });
              const moved = await db.claim.updateMany({ where: { policyholderCompanyId: co!.id, policyNumber: k.policyNumber, OR: [{ line: first.line }, ...(otherLine ? [] : [{ line: null }])] }, data: { policyNumber: r.number } });
              out.casesMoved += moved.count;
            }
          }
        } else {
          out.contractsCreated++;
          out.changes.push({ company: name, code: r.code, from: null, to: r.number, unit: r.unit, group: r.group });
          if (!dryRun && co) await db.policyholderContract.create({ data: { companyId: co.id, insurerTenantId, line: r.line, policyNumber: r.number, issuingUnit: r.unit, note, startDate: template?.startDate ?? null, endDate: template?.endDate ?? null } });
        }
      }
      for (const k of pool) out.leftAlone.push({ company: name, code: first.code, number: k.policyNumber });
    }
    if (!dryRun) {
      await this.audit.record({
        action: AuditAction.EDIT, tenantId: brokerTenantId, targetType: 'PolicyholderNumbersImport',
        metadata: { insurerTenantId, rows: rows.length, contractsUpdated: out.contractsUpdated, contractsCreated: out.contractsCreated, companiesCreated: out.companiesCreated, casesMoved: out.casesMoved },
      });
    }
    return out;
  }

  /** The sheet's name says the نوع بیمه‌نامه (the catalog's longest matching name wins). */
  private lineOfSheet(title0: string): string | null {
    const norm = (x: string) => x.replace(/‌/g, ' ').replace(/\s+/g, ' ').trim();
    const title = norm(fa(title0));
    const names = allKinds().flatMap((k) => {
      const l = norm(k.label);
      const inner = l.match(/\(([^)]+)\)/)?.[1]?.trim();
      const bare = norm(l.replace(/\([^)]*\)/g, ''));
      return [l, bare.replace(/ گروهی$/, ''), ...(inner ? [inner, `${bare.split(' ')[0]} ${inner}`] : [])].filter(Boolean).map((n) => ({ n, code: k.code }));
    }).sort((x, y) => y.n.length - x.n.length);
    return names.find((x) => title.includes(x.n))?.code ?? null;
  }

  // ── helpers ──
  private async company(id: string) {
    const co = await this.db().policyholderCompany.findUnique({ where: { id } });
    if (!co) throw new NotFoundException('شرکت بیمه‌گزار یافت نشد');
    return co;
  }

  private async assertInsurer(id: string) {
    const t = await this.db().tenant.findUnique({ where: { id }, select: { kind: true } });
    if (t?.kind !== 'INSURER') throw new BadRequestException('بیمه‌گر نامعتبر است');
  }

  /** The brokerage must be partnered with the insurer before its companies can route claims there. */
  private async ensurePartnership(brokerTenantId: string, insurerTenantId: string) {
    await this.db().brokerInsurerPartnership.upsert({
      where: { brokerTenantId_insurerTenantId: { brokerTenantId, insurerTenantId } },
      update: { isActive: true },
      create: { brokerTenantId, insurerTenantId, isActive: true },
    });
  }


  private text(v: ExcelJS.CellValue): string {
    if (v == null) return '';
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'object') {
      if ('richText' in v) return v.richText.map((t) => t.text).join('');
      if ('result' in v) return String(v.result ?? '');
      if ('text' in v) return String((v as any).text ?? '');
    }
    return String(v);
  }

  /** Jalali "1404/09/01" (Persian or Latin digits), or a real Excel date. */
  private date(v: ExcelJS.CellValue): Date | null {
    if (v instanceof Date) return v;
    const t = toAsciiDigits(this.text(v)).trim().replace(/-/g, '/');
    if (!/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(t)) return null;
    const d = fromJalali(t);
    return isNaN(d.getTime()) ? null : d;
  }
}
