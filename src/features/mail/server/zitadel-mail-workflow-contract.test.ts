import fs from 'node:fs';
import path from 'node:path';

describe('ZITADEL first-party Mail rollout workflow', () => {
  const workflow = fs.readFileSync(path.join(process.cwd(), '.github/workflows/mkety-zitadel-email-reconcile.yml'), 'utf8');

  it('requires an explicit manual provider test and activation choice', () => {
    expect(workflow).toContain('email_provider:');
    expect(workflow).toContain('test_provider:');
    expect(workflow).toContain('activate_provider:');
    expect(workflow).toContain("github.event_name == 'workflow_dispatch'");
    expect(workflow).toContain("inputs.test_provider == true");
    expect(workflow).toContain("inputs.activate_provider == true");
  });

  it('supports Mkety SMTP while preserving a tested Brevo rollback path', () => {
    expect(workflow).toContain('CLOUDFLARE_API_TOKEN');
    expect(workflow).toContain('smtp.mx.cloudflare.net:465');
    expect(workflow).toContain("&& 'api_token' || secrets.BREVO_SMTP_LOGIN");
    expect(workflow).toContain('info@mkety.com');
    expect(workflow).toContain('support@mkety.com');
    expect(workflow).toContain('Mkety First-Party Mail SMTP');
    expect(workflow).toContain('Mkety Brevo SMTP');
    expect(workflow).toContain('Legacy ZITADEL SMTP supports one provider; refusing to overwrite the active provider');
    expect(workflow).toContain('steps.smtp_test.outcome == \'success\'');
  });

  it('does not use Brevo SMTP credentials or reply-to when Mkety SMTP is selected', () => {
    expect(workflow).toContain('CLOUDFLARE_SMTP_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}');
    expect(workflow).toContain('SMTP_PASSWORD="$CLOUDFLARE_SMTP_API_TOKEN"');
    expect(workflow).not.toContain('MKETY_FIRST_PARTY_MAIL_SMTP_PASSWORD');
    expect(workflow).toContain('BREVO_SMTP_PASSWORD: ${{ secrets.BREVO_SMTP_KEY || secrets.BREVO_SMTP_PASSWORD || secrets.SMTP_PASSWORD || secrets.SMTP_KEY }}');
    expect(workflow).toContain('contains(github.event.head_commit.message, \'[zitadel-email-activate]\')');
    expect(workflow).toContain('SMTP_REPLY_TO: ${{ (inputs.email_provider == \'mkety\' || contains(github.event.head_commit.message, \'[zitadel-email-test]\') || contains(github.event.head_commit.message, \'[zitadel-email-activate]\')) && \'support@mkety.com\' || secrets.BREVO_REPLY_TO_EMAIL || secrets.SMTP_REPLY_TO || secrets.SUPPORT_EMAIL }}');
    expect(workflow).toContain('if [ "$EMAIL_PROVIDER" = "mkety" ]; then');
    expect(workflow).toContain('SMTP_PASSWORD="$CLOUDFLARE_SMTP_API_TOKEN"');
    expect(workflow).not.toContain("inputs.email_provider == 'mkety' && secrets.MKETY_FIRST_PARTY_MAIL_SMTP_PASSWORD || secrets.BREVO_SMTP_KEY");
  });

  it('masks credentials and logs provider metadata without secret values', () => {
    expect(workflow).toContain('echo "::add-mask::${!n}"');
    expect(workflow).toContain('process.env.PASSWORD');
    expect(workflow).toContain('ZITADEL_ACTIVE_EMAIL_PROVIDER_SAFE');
  });

  it('resolves the reserved tenant from the masked Platform Control slug without printing the slug', () => {
    const mailWorkflow = fs.readFileSync(path.join(process.cwd(), '.github/workflows/mkety-mail-production.yml'), 'utf8');
    const dbWorkflow = fs.readFileSync(path.join(process.cwd(), '.github/workflows/mkety-coolify-production-db-executor.yml'), 'utf8');
    const migrationRunner = fs.readFileSync(path.join(process.cwd(), 'ops/coolify-migration/run.sh'), 'utf8');
    expect(mailWorkflow).toContain('secrets.MKETY_PLATFORM_CONTROL_TENANT_SLUG');
    expect(mailWorkflow).toContain('Validate required Platform Control tenant slug');
    expect(mailWorkflow).toContain('::add-mask::$MKETY_PLATFORM_CONTROL_TENANT_SLUG');
    expect(mailWorkflow).toContain('needs.production-db.outputs.first_party_mail_tenant_id');
    expect(mailWorkflow).not.toContain('secrets.MKETY_FIRST_PARTY_MAIL_TENANT_ID');
    expect(migrationRunner).toContain('scripts/report-first-party-mail-readiness.ts');
    expect(dbWorkflow).toContain('MKETY_FIRST_PARTY_MAIL_TENANT_ID=');
    expect(dbWorkflow).toContain('::add-mask::$CONTROL_TENANT_SLUG');
    expect(mailWorkflow).toContain('APP_HOST_WORKER_NAME: mkety-app-host');
    expect(mailWorkflow).toContain('put "$PRODUCTION_WORKER_NAME" MKETY_FIRST_PARTY_MAIL_TENANT_ID "$MKETY_FIRST_PARTY_MAIL_TENANT_ID"');
    expect(mailWorkflow).toContain('put "$APP_HOST_WORKER_NAME" MKETY_FIRST_PARTY_MAIL_TENANT_ID "$MKETY_FIRST_PARTY_MAIL_TENANT_ID"');
    expect(mailWorkflow).toContain('put "$APP_HOST_WORKER_NAME" MKETY_MAIL_INTERNAL_SECRET "$internal_secret"');
    expect(mailWorkflow).toContain('put "$APP_HOST_WORKER_NAME" MKETY_MAIL_CONTENT_URL \'https://mail-content.mkety.com\'');
    expect(mailWorkflow).toContain("'MKETY_MAIL_CLOUDFLARE_ACCOUNT_ID'");
    expect(mailWorkflow.indexOf('Attach Mail runtime secrets')).toBeLessThan(
      mailWorkflow.indexOf("'MKETY_MAIL_CLOUDFLARE_ACCOUNT_ID'"),
    );
    expect(mailWorkflow).toContain('wrangler secret list --name "$APP_HOST_WORKER_NAME" --env="" --format json');
    expect(mailWorkflow).toContain('Missing required Mail runtime bindings on app-host Worker:');
    expect(mailWorkflow).toContain('Validate tenant binding before deployment');
    expect(mailWorkflow.indexOf('Validate tenant binding before deployment')).toBeLessThan(
      mailWorkflow.indexOf('Verify Cloudflare credentials'),
    );
    expect(dbWorkflow).toContain('process.env.CONTROL_TENANT_SLUG&&!tenantId');
  });
});


describe('ZITADEL SMTP request payload contract', () => {
  const workflow = fs.readFileSync(path.join(process.cwd(), '.github/workflows/mkety-zitadel-email-reconcile.yml'), 'utf8');

  it('always tests the submitted SMTP credentials and cannot skip a secret rotation', () => {
    expect(workflow).toContain('plain:{password:process.env.PASSWORD}');
    expect(workflow).toContain('admin/v1/email/smtp/_test');
    expect(workflow).not.toContain('admin/v1/email/smtp/$active_id/_test');
    expect(workflow).not.toContain('Selected SMTP configuration was tested while already active; no provider mutation required.');
    expect(workflow).not.toContain('if [ "$SMTP_ACTIVE_CONFIG" = "true" ]; then');
  });

  it('keeps SMTP fields at the request root and uses plain only to select auth mode', () => {
    expect(workflow).toContain('process.stdout.write(JSON.stringify({...smtp,plain:{password:process.env.PASSWORD}}));');
    expect(workflow).toContain('senderAddress:process.env.SENDER');
    expect(workflow).toContain('receiverAddress:process.env.RECEIVER');
    expect(workflow).toContain('password:process.env.PASSWORD');
    expect(workflow).toContain('x.password=x.plain?.password||\'\';delete x.plain;fs.writeFileSync');
    expect(workflow).not.toContain('JSON.stringify({plain:{');
    expect(workflow).not.toContain('admin/v1/email/smtp/$active_id/_test');
    expect(workflow).toContain('plain:{password:process.env.PASSWORD}');
    expect(workflow).not.toContain('skipping a test-provider switch.');
  });
});
