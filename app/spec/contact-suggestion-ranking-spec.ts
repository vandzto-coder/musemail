import { Contact } from '../src/flux/models/contact';
import { rankContactSuggestions } from '../src/flux/stores/contact-store';
import { parseEnterpriseContactsCsv } from '../internal_packages/contacts/lib/EnterpriseDirectory';

describe('Enterprise contact autocomplete ranking', function () {
  it('deduplicates by trimmed case-insensitive address and prefers the enterprise name', function () {
    const databaseContact = new Contact({
      id: 'database-contact',
      accountId: 'account-a',
      source: 'carddav',
      name: 'Old Address Book Name',
      email: 'RAHM@example.test',
    } as any);
    const enterprise = parseEnterpriseContactsCsv(
      'department,name,email\nSales,CDTech-OSRep-Rahm, rahm@EXAMPLE.test \n'
    ).contacts;

    const result = rankContactSuggestions(
      'rahm',
      [databaseContact],
      enterprise,
      'account-a',
      [],
      8
    );
    expect(result.length).toBe(1);
    expect(result[0].name).toBe('CDTech-OSRep-Rahm');
    expect(result[0].email).toBe('rahm@EXAMPLE.test');
    expect((result[0] as any).enterpriseDirectoryContact).toBe(true);
    expect((result[0] as any).enterpriseDepartment).toBe('Sales');
  });

  it('places prefix matches before contains matches while preserving order inside each group', function () {
    const firstContains = new Contact({
      id: 'contains-first',
      name: 'Sales Rahm',
      email: 'sales@example.test',
    });
    const secondPrefix = new Contact({
      id: 'prefix-second',
      name: 'Rahm Fan',
      email: 'rahm-fan@example.test',
    });
    const firstPrefix = new Contact({
      id: 'prefix-first',
      name: 'Rahm Team',
      email: 'team@example.test',
    });

    const result = rankContactSuggestions(
      'rahm',
      [firstContains, secondPrefix, firstPrefix],
      [],
      null,
      [],
      8
    );
    expect(result.map((contact) => contact.id)).toEqual([
      'prefix-second',
      'prefix-first',
      'contains-first',
    ]);
  });

  it('excludes invalid enterprise addresses and respects the visible result limit', function () {
    const contacts = parseEnterpriseContactsCsv(
      'department,name,email\nSales,Valid,valid@example.test\nSales,Invalid,not-an-email\nSales,Other,other@example.test\n'
    ).contacts;
    const result = rankContactSuggestions('sales', [], contacts, 'account-a', [], 1);
    expect(result.length).toBe(1);
    expect(result[0].name).not.toBe('Invalid');
  });
});
