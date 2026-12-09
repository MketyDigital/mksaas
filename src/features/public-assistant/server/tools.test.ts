import { PUBLIC_SUPPORT_TOOL_NAMES, resolvePublicRoute } from './tools';

describe('Public Mkety AI support tools', () => {
  it('exposes only the approved read-only informational tools', () => {
    expect(PUBLIC_SUPPORT_TOOL_NAMES).toEqual([
      'search_public_docs',
      'search_public_site',
      'get_public_pricing',
      'resolve_public_route',
      'get_public_product_summary',
    ]);
  });

  it('resolves known Mkety destinations to canonical customer routes', () => {
    expect(resolvePublicRoute('pricing')).toEqual({ label: 'Pricing', path: '/pricing' });
    expect(resolvePublicRoute('solutionhub')).toEqual({ label: 'SolutionHub', path: '/solutions' });
    expect(resolvePublicRoute('agent builder')).toEqual({ label: 'Platform', path: '/platform' });
    expect(resolvePublicRoute('academy')).toEqual({ label: 'Academy', path: '/academy' });
    expect(resolvePublicRoute('trading')).toEqual({ label: 'Enterprise', path: '/enterprise' });
    expect(resolvePublicRoute('media storage')).toEqual({ label: 'Mkety Media', path: 'https://media.mkety.com' });
  });

  it('resolves standalone product routes without confusing LMS with Academy', () => {
    expect(resolvePublicRoute('Mkety Assist')).toEqual({ label: 'Mkety Assist', path: 'https://assist.mkety.com' });
    expect(resolvePublicRoute('Mkety LMS')).toEqual({ label: 'Mkety LMS', path: '/lms' });
    expect(resolvePublicRoute('Mkety Mail')).toEqual({ label: 'Mkety Mail', path: '/mail' });
  });

  it('does not invent a private/internal route for an unknown destination', () => {
    expect(resolvePublicRoute('admin billing database')).toBeNull();
  });
});
