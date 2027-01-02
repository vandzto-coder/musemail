import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  decodeEnterpriseContactsCsv,
  enterpriseContactsFilePath,
  enterpriseDepartments,
  filterEnterpriseContacts,
  parseEnterpriseContactsCsv,
  readEnterpriseContactsCsv,
  saveEnterpriseContactsCsv,
} from '../lib/EnterpriseDirectory';

describe('Local enterprise contacts', function () {
  let configDir: string;

  beforeEach(function () {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-enterprise-contacts-'));
  });

  afterEach(function () {
    if (configDir && fs.existsSync(configDir))
      fs.rmSync(configDir, { recursive: true, force: true });
  });

  it('parses UTF-8 BOM, quoted commas, escaped quotes, and quoted newlines', function () {
    const report = parseEnterpriseContactsCsv(
      '\uFEFF部门,姓名,邮箱,职位,分机,手机\r\n销售中心,"张, 小明",xiaoming@example.test,"销售,主管",120,13800000000\r\n研发部,"李""工\n二组",li@example.test,,,\r\n'
    );

    expect(report.contacts.length).toBe(2);
    expect(report.contacts[0]).toEqual({
      id: 'enterprise-row-2',
      rowNumber: 2,
      department: '销售中心',
      name: '张, 小明',
      email: 'xiaoming@example.test',
      emailValid: true,
      title: '销售,主管',
      extension: '120',
      mobile: '13800000000',
    });
    expect(report.contacts[1].name).toBe('李"工\n二组');
    expect(report.contacts[1].title).toBeUndefined();
    expect(report.invalidEmailRows).toEqual([]);
  });

  it('decodes GBK files and leaves names intact', function () {
    const iconv = require('iconv-lite');
    const text = iconv.encode(
      '部门,姓名,邮箱\r\n销售中心,CDTech-OSRep-Rahm,rahm@example.test\r\n',
      'gbk'
    );
    const decoded = decodeEnterpriseContactsCsv(text);
    expect(parseEnterpriseContactsCsv(decoded).contacts[0].name).toBe('CDTech-OSRep-Rahm');
  });

  it('reports invalid and duplicate email rows without dropping records', function () {
    const report = parseEnterpriseContactsCsv(
      'department,name,email\nSales,Alice, Alice@Example.test \nSales,Bob,alice@example.test\nSales,No Email,\n,No Department,ok@example.test\n'
    );
    expect(report.contacts.length).toBe(4);
    expect(report.contacts[3].department).toBe('未分组');
    expect(report.duplicateEmailRows).toEqual([3]);
    expect(report.invalidEmailRows).toEqual([4]);
    expect(report.contacts[0].email).toBe('Alice@Example.test');
  });

  it('searches across departments and optional fields while preserving the selected department on clear', function () {
    const contacts = parseEnterpriseContactsCsv(
      'department,name,email,title,extension,mobile\n销售中心,CDTech-OSRep-Rahm,rahm@example.test,Sales Lead,312,13800000000\n研发部,Lin,lin@example.test,Display Engineer,,\n'
    ).contacts;
    expect(filterEnterpriseContacts(contacts, '研发部', 'rahm').map((item) => item.name)).toEqual([
      'CDTech-OSRep-Rahm',
    ]);
    expect(
      filterEnterpriseContacts(contacts, '研发部', 'engineer').map((item) => item.name)
    ).toEqual(['Lin']);
    expect(filterEnterpriseContacts(contacts, '研发部', '').map((item) => item.name)).toEqual([
      'Lin',
    ]);
  });

  it('shows the ten departments in the specified order and calculates 55 synthetic rows', function () {
    const names = [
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
    ];
    const counts = [3, 23, 5, 3, 2, 3, 2, 6, 5, 3];
    const rows = ['部门,姓名,邮箱'];
    names.forEach((department, departmentIndex) => {
      for (let index = 0; index < counts[departmentIndex]; index++) {
        const person = rows.length;
        rows.push(`${department},Synthetic Person ${person},person${person}@example.test`);
      }
    });
    const contacts = parseEnterpriseContactsCsv(rows.join('\n')).contacts;
    expect(contacts.length).toBe(55);
    expect(enterpriseDepartments(contacts)).toEqual(names);
    expect(
      names.map((name) => contacts.filter((contact) => contact.department === name).length)
    ).toEqual(counts);
  });

  it('keeps account files separate under persistent configuration and never includes account ids in the path', function () {
    const first = enterpriseContactsFilePath(configDir, 'account-one');
    const second = enterpriseContactsFilePath(configDir, 'account-two');
    expect(first).not.toBe(second);
    expect(first).toContain(path.join('contacts', 'enterprise'));
    expect(first).not.toContain('account-one');
    expect(second).not.toContain('account-two');
  });

  it('keeps the previous valid directory when a replacement CSV is malformed', function () {
    saveEnterpriseContactsCsv(
      configDir,
      'account-one',
      Buffer.from('department,name,email\nSales,Alice,alice@example.test\n', 'utf8')
    );
    expect(() =>
      saveEnterpriseContactsCsv(
        configDir,
        'account-one',
        Buffer.from('department,name\nSales,Bob\n')
      )
    ).toThrow();
    expect(readEnterpriseContactsCsv(configDir, 'account-one').contacts[0].name).toBe('Alice');
  });

  it('rejects missing required columns and reports malformed rows', function () {
    expect(() => parseEnterpriseContactsCsv('部门,姓名\n销售,小明\n')).toThrow();
    expect(() =>
      parseEnterpriseContactsCsv('department,name,email\nSales,Alice,alice@example.test,extra\n')
    ).toThrowError(/row 2/);
  });
});
