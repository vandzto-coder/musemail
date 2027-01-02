import fs from 'fs';
import path from 'path';

export interface EnterpriseDirectoryContact {
  id: string;
  rowNumber: number;
  department: string;
  name: string;
  email: string;
  emailValid: boolean;
  title?: string;
  extension?: string;
  mobile?: string;
}

export interface EnterpriseDirectoryImportResult {
  contacts: EnterpriseDirectoryContact[];
  invalidEmailRows: number[];
  duplicateEmailRows: number[];
}

export const ENTERPRISE_DEPARTMENT_ORDER = [
  '总经办',
  '销售中心',
  '研发部',
  '计划/仓库',
  '财务部',
  '生产/工程',
  '人事/行政',
  '项目部',
  '品质部',
  '采购部',
  '未分组',
];

export function enterpriseDepartments(contacts: EnterpriseDirectoryContact[]) {
  const departments = [...new Set(contacts.map((contact) => contact.department))];
  return [
    ...ENTERPRISE_DEPARTMENT_ORDER.filter((department) => departments.includes(department)),
    ...departments
      .filter((department) => !ENTERPRISE_DEPARTMENT_ORDER.includes(department))
      .sort((left, right) => left.localeCompare(right, 'zh-CN')),
  ];
}

const contactsCache = new Map<
  string,
  { modifiedAt: number; size: number; contacts: EnterpriseDirectoryContact[] }
>();

function accountFileKey(accountId: string) {
  return require('crypto').createHash('sha256').update(accountId).digest('hex').slice(0, 24);
}

/** Keep the local directory beside persistent user configuration, isolated by mail account. */
export function enterpriseContactsFilePath(configDirPath: string, accountId: string) {
  return path.join(configDirPath, 'contacts', 'enterprise', `${accountFileKey(accountId)}.csv`);
}

function parseCsvRows(input: string) {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let inQuotes = false;
  let afterQuote = false;

  const finishField = () => {
    row.push(value);
    value = '';
    afterQuote = false;
  };
  const finishRow = () => {
    finishField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"' && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
        afterQuote = true;
      } else {
        value += char;
      }
      continue;
    }

    if (afterQuote) {
      if (char === ',') finishField();
      else if (char === '\n' || char === '\r') {
        if (char === '\r' && text[i + 1] === '\n') i++;
        finishRow();
      } else if (/\s/.test(char)) {
        continue;
      } else {
        throw new Error(
          `CSV has unexpected content after a quoted field near row ${rows.length + 1}.`
        );
      }
      continue;
    }

    if (char === '"') {
      if (value.length !== 0) {
        throw new Error(`CSV has an unexpected quote near row ${rows.length + 1}.`);
      }
      inQuotes = true;
    } else if (char === ',') finishField();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      finishRow();
    } else {
      value += char;
    }
  }

  if (inQuotes) throw new Error(`CSV row ${rows.length + 1} has an unterminated quoted field.`);
  if (afterQuote || value.length > 0 || row.length > 0) finishRow();
  return rows;
}

export function decodeEnterpriseContactsCsv(bytes: Buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gbk').decode(bytes);
    } catch {
      throw new Error('CSV must use UTF-8 or GBK encoding.');
    }
  }
}

function headerIndex(headers: string[], candidates: string[]) {
  const normalized = headers.map((header) => header.trim().toLocaleLowerCase());
  return normalized.findIndex((header) => candidates.includes(header));
}

function field(fields: string[], index: number) {
  return index < 0 ? '' : (fields[index] || '').trim();
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseEnterpriseContactsCsv(input: string): EnterpriseDirectoryImportResult {
  const rows = parseCsvRows(input);
  const headers = rows.shift();
  if (!headers) return { contacts: [], invalidEmailRows: [], duplicateEmailRows: [] };

  const departmentIndex = headerIndex(headers, ['部门', 'department', 'department name']);
  const nameIndex = headerIndex(headers, ['姓名', 'name', 'full name']);
  const emailIndex = headerIndex(headers, ['邮箱', '电子邮箱', 'email', 'email address']);
  if (departmentIndex < 0 || nameIndex < 0 || emailIndex < 0) {
    throw new Error('CSV must include department, name, and email columns.');
  }
  const titleIndex = headerIndex(headers, [
    '职位',
    '岗位',
    '职务',
    'title',
    'job title',
    'position',
  ]);
  const extensionIndex = headerIndex(headers, ['分机', 'extension', 'ext']);
  const mobileIndex = headerIndex(headers, ['手机', '手机号', 'mobile', 'mobile phone']);

  const contacts: EnterpriseDirectoryContact[] = [];
  const invalidEmailRows: number[] = [];
  const duplicateEmailRows: number[] = [];
  const firstRowByEmail = new Map<string, number>();
  rows.forEach((fields, index) => {
    const rowNumber = index + 2;
    if (fields.every((item) => !item.trim())) return;
    if (fields.length > headers.length) {
      throw new Error(`CSV row ${rowNumber} has more columns than the header.`);
    }
    const department = field(fields, departmentIndex) || '未分组';
    const name = field(fields, nameIndex);
    const email = field(fields, emailIndex);
    const emailValid = EMAIL_PATTERN.test(email);
    if (!emailValid) invalidEmailRows.push(rowNumber);
    const emailKey = email.trim().toLocaleLowerCase();
    if (emailValid && firstRowByEmail.has(emailKey)) duplicateEmailRows.push(rowNumber);
    else if (emailValid) firstRowByEmail.set(emailKey, rowNumber);

    contacts.push({
      id: `enterprise-row-${rowNumber}`,
      rowNumber,
      department,
      name,
      email,
      emailValid,
      ...(field(fields, titleIndex) ? { title: field(fields, titleIndex) } : {}),
      ...(field(fields, extensionIndex) ? { extension: field(fields, extensionIndex) } : {}),
      ...(field(fields, mobileIndex) ? { mobile: field(fields, mobileIndex) } : {}),
    });
  });
  return { contacts, invalidEmailRows, duplicateEmailRows };
}

export function filterEnterpriseContacts(
  contacts: EnterpriseDirectoryContact[],
  department: string | null,
  search: string
) {
  const normalizedSearch = search.trim().toLocaleLowerCase();
  return contacts.filter((contact) => {
    // A search always spans the whole company; the selected department remains underneath and
    // returns when the search is cleared.
    if (!normalizedSearch && department && contact.department !== department) return false;
    const searchable = [
      contact.department,
      contact.name,
      contact.email,
      contact.title || '',
      contact.extension || '',
      contact.mobile || '',
    ];
    return (
      !normalizedSearch ||
      searchable.some((value) => value.toLocaleLowerCase().includes(normalizedSearch))
    );
  });
}

export function readEnterpriseContactsCsv(configDirPath: string, accountId: string) {
  const filePath = enterpriseContactsFilePath(configDirPath, accountId);
  if (!fs.existsSync(filePath))
    return { contacts: [], invalidEmailRows: [], duplicateEmailRows: [] };
  return parseEnterpriseContactsCsv(decodeEnterpriseContactsCsv(fs.readFileSync(filePath)));
}

export function enterpriseContactsForAutocomplete(
  configDirPath: string,
  accountId: string
): EnterpriseDirectoryContact[] {
  const filePath = enterpriseContactsFilePath(configDirPath, accountId);
  if (!fs.existsSync(filePath)) return [];
  const stat = fs.statSync(filePath);
  const cached = contactsCache.get(filePath);
  if (cached && cached.modifiedAt === stat.mtimeMs && cached.size === stat.size)
    return cached.contacts;
  const parsed = parseEnterpriseContactsCsv(decodeEnterpriseContactsCsv(fs.readFileSync(filePath)));
  contactsCache.set(filePath, {
    modifiedAt: stat.mtimeMs,
    size: stat.size,
    contacts: parsed.contacts,
  });
  return parsed.contacts;
}

export async function importEnterpriseContactsCsv(configDirPath: string, accountId: string) {
  const { dialog } = require('@electron/remote');
  const result = await dialog.showOpenDialog({
    title: '导入企业通讯录 CSV',
    buttonLabel: '导入',
    properties: ['openFile'],
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const sourcePath = result.filePaths[0];
  const bytes = fs.readFileSync(sourcePath);
  const saved = saveEnterpriseContactsCsv(configDirPath, accountId, bytes);
  return saved;
}

export function saveEnterpriseContactsCsv(configDirPath: string, accountId: string, bytes: Buffer) {
  const report = parseEnterpriseContactsCsv(decodeEnterpriseContactsCsv(bytes));
  if (report.contacts.length === 0) throw new Error('CSV does not contain any contacts.');

  const targetPath = enterpriseContactsFilePath(configDirPath, accountId);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tempPath, bytes);
    fs.renameSync(tempPath, targetPath);
  } catch (error) {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    throw error;
  }
  contactsCache.delete(targetPath);
  return { ...report, path: targetPath };
}
