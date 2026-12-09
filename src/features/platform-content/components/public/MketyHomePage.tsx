import {
  ArrowRight,
  BookOpen,
  Bot,
  CheckCircle2,
  Cloud,
  Layers3,
  Mail,
  Rocket,
  Shield,
  Workflow,
} from 'lucide-react';
import Link from 'next/link';

import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/components/ui';

import { MketyProductShowcase, type MketyShowcaseGroup } from './MketyPublicExperience';
import { MketyPublicShell } from './MketyPublicShell';
import type {
  PlatformAcademySectionInput,
  PlatformEnterpriseSectionInput,
  PlatformFaqItemInput,
  PlatformFooterGroupInput,
  PlatformHeroSectionInput,
  PlatformNavigationItemInput,
  PlatformOverviewSectionInput,
  PlatformPricingPlanInput,
  PlatformSiteSettingsInput,
  PlatformSolutionHubSectionInput,
  PlatformTrustSectionInput,
  PlatformWorkspaceSectionInput,
} from '../../schemas';

interface MketyHomePageProps {
  content: {
    settings: PlatformSiteSettingsInput;
    navigation: PlatformNavigationItemInput[];
    hero: PlatformHeroSectionInput;
    platformOverview: PlatformOverviewSectionInput;
    workspaces: PlatformWorkspaceSectionInput;
    solutionHub: PlatformSolutionHubSectionInput;
    academy: PlatformAcademySectionInput;
    enterprise: PlatformEnterpriseSectionInput;
    trust: PlatformTrustSectionInput;
    pricingPlans: PlatformPricingPlanInput[];
    faqItems: PlatformFaqItemInput[];
    footerGroups: PlatformFooterGroupInput[];
  };
}

const workspaceIcons = [Bot, Workflow, Rocket, Layers3];
const contentIcons = [Layers3, Workflow, Shield, Rocket];

type ContentSection =
  | PlatformOverviewSectionInput
  | PlatformSolutionHubSectionInput
  | PlatformAcademySectionInput
  | PlatformEnterpriseSectionInput
  | PlatformTrustSectionInput;

function PublicContentSection({ section, muted = false }: { section: ContentSection; muted?: boolean }) {
  return (
    <section className="px-4 py-12 md:py-16">
      <div className="container mx-auto">
        <div
          className={
            muted
              ? 'overflow-hidden rounded-[2rem] border bg-muted/25 p-6 md:p-10'
              : 'overflow-hidden rounded-[2rem] border bg-card/55 p-6 shadow-sm md:p-10'
          }
        >
          <div className="grid gap-8 lg:grid-cols-[0.75fr_1.25fr] lg:items-start">
            <div className="lg:sticky lg:top-24">
              <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">{section.eyebrow}</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight md:text-4xl">{section.title}</h2>
              <p className="mt-4 leading-7 text-muted-foreground">{section.description}</p>
              {section.cta && (
                <Button asChild variant="outline" className="mt-6 rounded-xl">
                  <Link href={section.cta.href}>{section.cta.label}</Link>
                </Button>
              )}
            </div>

            {section.items.length > 0 && (
              <div className="grid auto-rows-[minmax(10rem,auto)] gap-4 md:grid-cols-2">
                {section.items.map((item, index) => {
                  const Icon = contentIcons[index % contentIcons.length] ?? Layers3;
                  return (
                  <Card
                    key={item.key}
                    className={
                      index === 0 && section.items.length > 2
                        ? 'rounded-3xl border-primary/15 bg-background/80 md:row-span-2'
                        : 'rounded-3xl border-primary/10 bg-background/80'
                    }
                  >
                    <CardHeader>
                      <div className="mb-5 flex items-start justify-between gap-3">
                        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                          <Icon className="h-4 w-4" />
                        </span>
                        {item.badge && (
                          <span className="rounded-full border bg-card px-3 py-1 text-xs font-medium text-primary">
                            {item.badge}
                          </span>
                        )}
                      </div>
                      <CardTitle>{item.title}</CardTitle>
                      <CardDescription className="leading-6">{item.description}</CardDescription>
                    </CardHeader>
                    {item.href && (
                      <CardContent>
                        <Link href={item.href} className="text-sm font-medium text-primary hover:underline">
                          Learn more →
                        </Link>
                      </CardContent>
                    )}
                  </Card>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export function MketyHomePage({ content }: MketyHomePageProps) {
  const {
    settings,
    hero,
    navigation,
    platformOverview,
    workspaces,
    solutionHub,
    academy,
    enterprise,
    trust,
    pricingPlans,
    faqItems,
    footerGroups,
  } = content;

  const showcaseGroups: MketyShowcaseGroup[] = [
    {
      id: 'platform',
      label: 'Platform',
      eyebrow: platformOverview.eyebrow,
      title: platformOverview.title,
      description: platformOverview.description,
      href: '/platform',
      items: platformOverview.items,
    },
    {
      id: 'workspaces',
      label: 'Workspaces',
      eyebrow: workspaces.eyebrow,
      title: workspaces.title,
      description: workspaces.description,
      href: '/workspaces',
      items: workspaces.items,
    },
    {
      id: 'solutions',
      label: 'Solutions',
      eyebrow: solutionHub.eyebrow,
      title: solutionHub.title,
      description: solutionHub.description,
      href: '/solutions',
      items: solutionHub.items,
    },
    {
      id: 'academy',
      label: 'Academy',
      eyebrow: academy.eyebrow,
      title: academy.title,
      description: academy.description,
      href: '/academy',
      items: academy.items,
    },
  ];

  return (
    <MketyPublicShell settings={settings} navigation={navigation} footerGroups={footerGroups}>
      <section className="relative overflow-hidden border-b bg-gradient-to-b from-primary/[0.12] via-background to-background">
        <div className="pointer-events-none absolute left-1/2 top-0 h-[36rem] w-[36rem] -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" />
        <div className="container relative mx-auto grid min-w-0 gap-12 px-4 py-16 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:py-24">
          <div className="flex flex-col justify-center">
            <div className="mb-6 inline-flex w-fit items-center gap-2 rounded-full border bg-background/80 px-4 py-2 text-sm font-medium text-primary shadow-sm backdrop-blur">
              <Shield className="h-4 w-4" />
              {hero.badge}
            </div>
            <h1 className="max-w-4xl text-4xl font-bold tracking-tight md:text-6xl lg:text-7xl">{hero.headline}</h1>
            <p className="mt-6 max-w-2xl text-lg leading-8 text-muted-foreground">{hero.subheadline}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button asChild size="lg" className="rounded-xl">
                <Link href={hero.primaryCta.href}>
                  {hero.primaryCta.label}
                  <ArrowRight className="ml-2 h-4 w-4" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline" className="rounded-xl bg-background/70">
                <Link href={hero.secondaryCta.href}>
                  <BookOpen className="mr-2 h-4 w-4" />
                  {hero.secondaryCta.label}
                </Link>
              </Button>
            </div>
          </div>

          <div className="relative mx-auto min-w-0 w-full max-w-2xl rounded-[2rem] border border-primary/20 bg-card/70 p-4 shadow-[0_32px_100px_-36px_hsl(var(--primary)/0.5)] backdrop-blur-xl sm:p-5">
            <div className="grid gap-3 sm:grid-cols-2">
              {hero.previewItems.slice(0, 4).map((item, index) => (
                <div
                  key={item.label}
                  className={
                    index === 0
                      ? 'rounded-3xl border border-primary/15 bg-background/90 p-5 sm:row-span-2 sm:p-6'
                      : 'rounded-3xl border bg-background/80 p-5'
                  }
                >
                  <div className="mb-5 flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                      0{index + 1}
                    </span>
                    <span className="h-2 w-2 rounded-full bg-primary/70" />
                  </div>
                  <p className={index === 0 ? 'text-lg font-semibold' : 'font-semibold'}>{item.label}</p>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{item.description}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <MketyProductShowcase groups={showcaseGroups} />

      <div id="platform">
        <PublicContentSection section={platformOverview} />
      </div>

      <section id="workspaces" className="px-4 py-12 md:py-16">
        <div className="container mx-auto overflow-hidden rounded-[2rem] border bg-muted/20 p-6 md:p-10">
          <div className="max-w-3xl">
            <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">{workspaces.eyebrow}</p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight md:text-4xl">{workspaces.title}</h2>
            {workspaces.description && <p className="mt-4 text-muted-foreground">{workspaces.description}</p>}
          </div>
          <div className="mt-10 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {workspaces.items.map((item, index) => {
              const Icon = workspaceIcons[index] ?? Layers3;
              return (
                <Card
                  key={item.key}
                  className="rounded-3xl border-primary/10 bg-background/80 transition hover:-translate-y-1 hover:shadow-lg motion-reduce:transform-none motion-reduce:transition-none"
                >
                  <CardHeader>
                    <div className="mb-6 flex items-center justify-between">
                      <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                        <Icon className="h-5 w-5" />
                      </span>
                      {item.badge && (
                        <span className="rounded-full border bg-card px-3 py-1 text-xs font-medium text-primary">
                          {item.badge}
                        </span>
                      )}
                    </div>
                    <CardTitle>{item.title}</CardTitle>
                    <CardDescription className="leading-6">{item.description}</CardDescription>
                  </CardHeader>
                  {item.href && (
                    <CardContent>
                      <Link href={item.href} className="text-sm font-medium text-primary hover:underline">
                        Explore {item.title} →
                      </Link>
                    </CardContent>
                  )}
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      <div id="solutions">
        <PublicContentSection section={solutionHub} />
      </div>

      <section className="px-4 py-10 md:py-12">
        <div className="container mx-auto">
          <div className="grid gap-6 overflow-hidden rounded-[2rem] border border-primary/15 bg-gradient-to-br from-primary/[0.08] via-card/70 to-background p-6 shadow-sm md:p-10 lg:grid-cols-[1.15fr_0.85fr] lg:items-center">
            <div>
              <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">Mkety Media</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight md:text-4xl">Store once. Deliver everywhere.</h2>
              <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
                Mkety Media is a media storage and delivery product for businesses. Upload images, videos and files,
                organize them into buckets, and use permanent cached Mkety links across websites, landing pages, apps,
                campaigns and content systems.
              </p>
              <Button asChild className="mt-6 rounded-xl">
                <Link href="https://media.mkety.com">
                  Explore Mkety Media
                  <ArrowRight className="ml-2 h-4 w-4" />
                </Link>
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              <Card className="rounded-3xl border-primary/10 bg-background/80">
                <CardHeader>
                  <CardTitle className="text-base">Media storage and delivery in one product</CardTitle>
                  <CardDescription className="leading-6">
                    Media storage, secure direct uploads, cached delivery, usage monitoring, team access and
                    full-library export without managing storage credentials or CDN configuration.
                  </CardDescription>
                </CardHeader>
              </Card>
              <Card className="rounded-3xl border-primary/10 bg-background/80">
                <CardHeader>
                  <CardTitle className="text-base">Predictable plans that can scale</CardTitle>
                  <CardDescription className="leading-6">
                    Public plans use prepaid hard limits, with Starter, Growth and Business options. Enterprise supports
                    custom limits, branded media domains and tailored infrastructure requirements.
                  </CardDescription>
                </CardHeader>
              </Card>
            </div>
          </div>
        </div>
      </section>

      <section className="px-4 py-10 md:py-12">
        <div className="container mx-auto grid gap-6 rounded-[2rem] border border-primary/15 bg-card/55 p-6 md:p-10 lg:grid-cols-[1.15fr_0.85fr] lg:items-center">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">Mkety Trading</p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight md:text-4xl">Specialist trading technology, built for the way you work.</h2>
            <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
              Mkety Trading is a standalone enterprise product for approved trading workflows and specialist implementations.
              Explore the product, then speak with our team about access and the requirements of your organization.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button asChild className="rounded-xl"><Link href="https://trade.mkety.com">Explore Mkety Trading <ArrowRight className="ml-2 h-4 w-4" /></Link></Button>
              <Button asChild variant="outline" className="rounded-xl"><Link href="/contact#enterprise">Discuss Trading access</Link></Button>
            </div>
          </div>
          <div className="rounded-3xl border bg-background/80 p-6">
            <p className="font-semibold">A separate product, connected where it matters</p>
            <p className="mt-2 leading-7 text-muted-foreground">
              Trading has its own application and commercial terms. Mkety can connect approved identity, billing and support paths without presenting it as a standard Platform subscription.
            </p>
          </div>
        </div>
      </section>

      <section className="px-4 py-10 md:py-12">
        <div className="container mx-auto">
          <div className="grid gap-6 overflow-hidden rounded-[2rem] border border-primary/15 bg-gradient-to-br from-card via-background to-primary/[0.06] p-6 shadow-sm md:p-10 lg:grid-cols-[0.85fr_1.15fr] lg:items-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <Mail className="h-7 w-7" />
            </div>
            <div>
              <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">Mkety Mail</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight md:text-4xl">Professional email and customer communication in Mkety.</h2>
              <p className="mt-4 max-w-3xl leading-7 text-muted-foreground">
                Run business mailboxes, aliases, forwarding, shared inboxes, Customer Updates, templates, transactional API and delivery analytics with separately subscribed Mail plans and clear usage limits.
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <Button asChild className="rounded-xl">
                  <Link href="/mail">
                    Explore Mkety Mail
                    <ArrowRight className="ml-2 h-4 w-4" />
                  </Link>
                </Button>
                <Button asChild variant="outline" className="rounded-xl">
                  <Link href="/enterprise">Enterprise Mail</Link>
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="px-4 py-10 md:py-12">
        <div className="container mx-auto grid gap-6 rounded-[2rem] border border-primary/15 bg-card/55 p-6 md:p-10 lg:grid-cols-[1.15fr_0.85fr] lg:items-center">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">Mkety Assist</p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight md:text-4xl">Better customer conversations, with less manual work.</h2>
            <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
              Configure intelligent assistants with your own business knowledge, automate customer conversations,
              manage follow-ups and bring your team in when customers need personal attention.
            </p>
            <p className="mt-3 text-sm font-semibold">Business plans from $100/month.</p>
            <Button asChild className="mt-6 rounded-xl"><Link href="https://assist.mkety.com">Explore Mkety Assist <ArrowRight className="ml-2 h-4 w-4" /></Link></Button>
          </div>
          <div className="rounded-3xl border bg-background/80 p-6">
            <p className="font-semibold">Your assistants, knowledge and conversations in one workspace</p>
            <p className="mt-2 leading-7 text-muted-foreground">
              Connect supported messaging channels, manage assistant behavior and track MKredit usage with your own subscription.
            </p>
          </div>
        </div>
      </section>

      <section className="px-4 py-10 md:py-12">
        <div className="container mx-auto grid gap-6 rounded-[2rem] border border-primary/15 bg-card/55 p-6 md:p-10 lg:grid-cols-[1.15fr_0.85fr] lg:items-center">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">Mkety LMS</p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight md:text-4xl">Your own learning platform. Your own brand.</h2>
            <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
              Run courses, manage learners, deliver protected learning media, administer assessments and issue certificates
              with subscription-based learning management software.
            </p>
            <p className="mt-3 text-sm font-semibold">Business subscriptions from $100/month.</p>
            <Button asChild className="mt-6 rounded-xl"><Link href="/lms">Explore Mkety LMS <ArrowRight className="ml-2 h-4 w-4" /></Link></Button>
          </div>
          <div className="rounded-3xl border bg-background/80 p-6">
            <p className="font-semibold">Learning software in action</p>
            <p className="mt-2 leading-7 text-muted-foreground">
              Mkety Academy runs on Mkety LMS, the same learning platform available to subscribers. <Link href="/lms#faq" className="font-medium text-primary hover:underline">See Mkety LMS in action.</Link>
            </p>
          </div>
        </div>
      </section>

      <div id="academy">
        <PublicContentSection section={academy} muted />
      </div>
      <div id="enterprise">
        <PublicContentSection section={enterprise} />
      </div>
      <PublicContentSection section={trust} muted />

      <section className="px-4 py-10 md:py-12">
        <div className="container mx-auto">
          <div className="overflow-hidden rounded-[2rem] border border-primary/15 bg-card/55 p-6 shadow-sm md:p-10">
            <div className="grid gap-8 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
              <div>
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <Cloud className="h-5 w-5" />
                </div>
                <p className="mt-5 text-sm font-semibold uppercase tracking-[0.25em] text-primary">
                  Infrastructure ecosystem
                </p>
                <h2 className="mt-3 text-3xl font-bold tracking-tight md:text-4xl">
                  Built to operate across major cloud and AI ecosystems.
                </h2>
                <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
                  Mkety uses and integrates with established infrastructure ecosystems across its products and delivery
                  architecture. Provider availability varies by product, region, plan, workload and Enterprise scope.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {['Cloudflare', 'Oracle Cloud Infrastructure', 'AWS', 'Microsoft Azure', 'Google Cloud'].map(
                  (provider) => (
                    <div
                      key={provider}
                      className="flex min-h-20 items-center justify-center rounded-2xl border bg-background/80 px-4 text-center text-sm font-semibold"
                    >
                      {provider}
                    </div>
                  ),
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="pricing" className="px-4 py-12 md:py-16">
        <div className="container mx-auto rounded-[2rem] border bg-card/60 p-6 shadow-sm md:p-10">
          <div className="mx-auto max-w-3xl text-center">
            <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">
              Plans, Pricing, Credits, Usage
            </p>
            <h2 className="mt-3 text-3xl font-bold md:text-4xl">Plans that match how you want to build.</h2>
          </div>
          <div className="mt-10 grid gap-4 md:grid-cols-3">
            {pricingPlans.map((plan) => (
              <Card
                key={plan.key}
                className={
                  plan.highlighted
                    ? 'rounded-3xl border-primary bg-background shadow-lg'
                    : 'rounded-3xl bg-background/80'
                }
              >
                <CardHeader>
                  <CardTitle>{plan.name}</CardTitle>
                  <p className="text-2xl font-bold">{plan.priceLabel}</p>
                  {plan.billingLabel && <CardDescription>{plan.billingLabel}</CardDescription>}
                  <CardDescription>{plan.description}</CardDescription>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-3 text-sm text-muted-foreground">
                    {plan.features.map((feature) => (
                      <li key={feature} className="flex gap-2">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 text-primary" />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                  <Button asChild className="mt-6 w-full rounded-xl" variant={plan.highlighted ? 'default' : 'outline'}>
                    <Link href={plan.ctaHref}>{plan.ctaLabel}</Link>
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </section>

      <section className="px-4 py-12 md:py-16">
        <div className="container mx-auto grid gap-4 md:grid-cols-3">
          {faqItems.map((item) => (
            <Card key={item.question} className="rounded-3xl bg-muted/20">
              <CardHeader>
                <CardTitle className="text-base">{item.question}</CardTitle>
                <CardDescription className="leading-6">{item.answer}</CardDescription>
              </CardHeader>
            </Card>
          ))}
        </div>
      </section>
    </MketyPublicShell>
  );
}
