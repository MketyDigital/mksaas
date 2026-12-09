import { buildPublicSystemPrompt, planPublicSupportTools } from './support';

describe('Mkety public support-agent behavior', () => {
  it('plans pricing and navigation tools for a pricing where-to question', () => {
    expect(planPublicSupportTools('Where can I see the plans and pricing?')).toEqual(
      expect.arrayContaining(['get_public_pricing', 'resolve_public_route']),
    );
  });

  it('plans docs and product knowledge for a how-to product question', () => {
    expect(planPublicSupportTools('How does Mkety Automation work?')).toEqual(
      expect.arrayContaining(['search_public_docs', 'get_public_product_summary']),
    );
  });

  it('recognizes Mkety Mail and business-email questions as Mkety product questions', () => {
    expect(planPublicSupportTools('What are the Mkety Mail plans for business email?')).toEqual(
      expect.arrayContaining(['search_public_docs', 'get_public_product_summary', 'get_public_pricing']),
    );
  });

  it.each(['Mkety Assist', 'Mkety LMS', 'Mkety Mail'])('retrieves product facts for %s pricing and links', (product) => {
    expect(planPublicSupportTools('Where can I see ' + product + ' pricing?')).toContain('get_public_product_summary');
  });

  it('recognizes generic media-storage questions as Mkety product questions', () => {
    expect(planPublicSupportTools('Do you offer media storage and file hosting?')).toEqual(
      expect.arrayContaining(['search_public_docs', 'get_public_product_summary']),
    );
  });

  it('hard-bounds the agent to production-safe public informational support', () => {
    const prompt = buildPublicSystemPrompt('PUBLIC CONTEXT');
    expect(prompt).toMatch(/public-facing Mkety support assistant/i);
    expect(prompt).toMatch(/never claim access to a visitor.*private/i);
    expect(prompt).toMatch(/do not disclose.*repositories.*github/i);
    expect(prompt).toMatch(/do not repeat or name.*source-control/i);
    expect(prompt).toMatch(/public Mkety information/i);
    expect(prompt).toMatch(/growth.*pro.*business.*not.*current.*platform/i);
    expect(prompt).toMatch(/academy\.mkety\.com/i);
    expect(prompt).toMatch(/mkety media.*media\.mkety\.com/i);
    expect(prompt).toMatch(/mail starter.*\$4\.99.*mail growth.*\$9\.99.*mail business.*\$24\.99/i);
    expect(prompt).toMatch(/enterprise mkety ai.*separate.*normal ai workspace/i);
    expect(prompt).toMatch(/starter.*growth.*business/i);
    expect(prompt).toMatch(/trading.*sales.*pricing.*quotes.*access requests.*enterprise/i);
    expect(prompt).toMatch(/do not send a new buyer there to purchase/i);
    expect(prompt).toMatch(/asks where to buy trading.*contact#enterprise.*do not present the trading product url as a purchase destination/i);
    expect(prompt).toMatch(/public academy discovery is ai-first/i);
    expect(prompt).toMatch(/explicitly asks where to access or open Mkety Academy/i);
    expect(prompt).toContain('PUBLIC CONTEXT');
  });
});
