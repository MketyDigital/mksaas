import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('temporary first-party Mail route action database lifecycle', () => {
  it('runs prepare and remove in fresh server-action database contexts', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/features/mail/server/mail-cutover-actions.ts'),
      'utf8',
    );

    expect(source).toContain(
      'return withServerActionDatabase(() =>\n    prepareFirstPartyMailTestRoutesImpl(opsTenantSlug, previousState, formData),',
    );
    expect(source).toContain(
      'return withServerActionDatabase(() => removeFirstPartyMailTestRoutesImpl(opsTenantSlug));',
    );
  });
});
