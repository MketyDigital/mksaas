type DnsRecord = { type?: string; name?: string; content?: string };

export type MailDomainProvisioningPolicy = {
  allowed: boolean;
  configureRouting: boolean;
  configureSending: boolean;
};

function normalizeName(value: string) {
  return value.trim().toLowerCase().replace(/\.$/, '');
}

function normalizeContent(type: string, value: string) {
  const content = type.toUpperCase() === 'TXT' ? value.replaceAll('"', '').trim() : value.trim().replace(/\.$/, '').toLowerCase();
  return content.replace(/\s+/g, ' ');
}

function normalizeDkimContent(value: string) {
  const tags = normalizeContent('TXT', value).split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const separator = part.indexOf('=');
    if (separator < 1) return null;
    const key = part.slice(0, separator).trim().toLowerCase();
    const tagValue = part.slice(separator + 1).replace(/\s+/g, '').trim();
    return key && tagValue ? key + '=' + tagValue : null;
  });
  return tags.includes(null) || !tags.length ? '' : tags.sort().join(';');
}

function matchesDnsContent(type: string, actual: string, expected: string) {
  if (type.toUpperCase() === 'TXT' && expected.trim().toLowerCase().startsWith('v=dkim1')) {
    const normalizedExpected = normalizeDkimContent(expected);
    return Boolean(normalizedExpected) && normalizeDkimContent(actual) === normalizedExpected;
  }
  return actual === expected;
}

export function isFirstPartyMailDomain(domain: string, tenantId: string, configuredTenantId: string) {
  return ['mkety.com', 'mail.mkety.com'].includes(normalizeName(domain)) &&
    Boolean(configuredTenantId.trim()) &&
    tenantId === configuredTenantId.trim();
}

export function shouldCreatePerMailboxWorkerRule(domain: string, isFirstPartyTenant: boolean) {
  return !(normalizeName(domain) === 'mkety.com' && isFirstPartyTenant);
}

export function getMailDomainProvisioningPolicy(domain: string, isFirstPartyTenant = false): MailDomainProvisioningPolicy {
  const normalized = normalizeName(domain);
  if (normalized === 'inbound-test.mkety.com') {
    // This reserved ingress-only hostname is provisioned by the first-party
    // cutover action, which verifies the DNS scope before enabling routing.
    return { allowed: false, configureRouting: false, configureSending: false };
  }

  if (normalized === 'mkety.com') {
    return isFirstPartyTenant
      ? { allowed: true, configureRouting: false, configureSending: true }
      : { allowed: false, configureRouting: false, configureSending: false };
  }

  if (normalized === 'mail.mkety.com') {
    // This hostname serves the Mkety Mail app through a Worker custom domain.
    // Configure outbound sender authentication only; inbound routing/MX changes
    // here can conflict with the application hostname and existing mail provider.
    return isFirstPartyTenant
      ? { allowed: true, configureRouting: false, configureSending: true }
      : { allowed: false, configureRouting: false, configureSending: false };
  }

  return { allowed: true, configureRouting: true, configureSending: true };
}

export function areCloudflareEmailAuthRecordsPublished(
  domain: string,
  sendingEnabled: boolean,
  expectedRecords: DnsRecord[],
  publishedRecords: DnsRecord[],
) {
  if (!sendingEnabled) return false;

  const normalizedDomain = normalizeName(domain);
  const expected = expectedRecords
    .filter((record): record is { type: string; name: string; content: string } =>
      Boolean(record.type && record.name && record.content),
    )
    .map((record) => ({
      type: record.type.toUpperCase(),
      name: normalizeName(record.name),
      content: normalizeContent(record.type, record.content),
    }));

  const spf = expected.find((record) =>
    record.type === 'TXT' &&
    (record.name === normalizedDomain || record.name === `cf-bounce.${normalizedDomain}`) &&
    record.content.toLowerCase().startsWith('v=spf1'),
  );
  const dkim = expected.find((record) =>
    ['TXT', 'CNAME'].includes(record.type) &&
    record.name.includes('._domainkey.'),
  );
  const expectedDmarc = expected.find((record) =>
    record.type === 'TXT' &&
    record.name === `_dmarc.${normalizedDomain}` &&
    record.content.toLowerCase().startsWith('v=dmarc1'),
  );
  if (!spf || !dkim) return false;

  const published = publishedRecords
    .filter((record): record is { type: string; name: string; content: string } =>
      Boolean(record.type && record.name && record.content),
    )
    .map((record) => ({
      type: record.type.toUpperCase(),
      name: normalizeName(record.name),
      content: normalizeContent(record.type, record.content),
    }));

  const dmarc = published.find((record) =>
    record.type === 'TXT' &&
    record.name === `_dmarc.${normalizedDomain}` &&
    record.content.toLowerCase().startsWith('v=dmarc1'),
  );
  if (!dmarc) return false;
  if (expectedDmarc && normalizedDomain !== 'mkety.com' &&
    dmarc.content !== expectedDmarc.content) return false;

  return [spf, dkim].every((required) =>
    published.some((actual) =>
      actual.type === required.type &&
      actual.name === required.name &&
      matchesDnsContent(required.type, actual.content, required.content),
    ),
  );
}
