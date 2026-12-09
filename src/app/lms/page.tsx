import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

export const metadata: Metadata = {
  title: { absolute: 'Mkety LMS — Branded Learning Management Software' },
  description: 'Run your own branded learning platform with Mkety LMS. Manage courses, learners, assessments, protected media and certificates.',
  alternates: { canonical: 'https://mkety.com/lms' },
  openGraph: {
    title: 'Mkety LMS — Branded Learning Management Software',
    description: 'Run your own branded learning platform with Mkety LMS.',
    url: 'https://mkety.com/lms',
  },
};

const features = [
  ['Your brand, your platform', 'Personalize your learning platform with your organization’s branding and a supported custom domain.'],
  ['Courses and lessons', 'Organize learning materials into courses, modules and lessons, with structured progression and completion requirements.'],
  ['Learner administration', 'Manage student access, enrolment, course assignments and learning progress.'],
  ['Assessments and certificates', 'Use quizzes and assessments to check understanding and issue certificates for eligible course completion.'],
  ['Protected learning media', 'Deliver video lessons and educational resources to authorized learners using access-controlled delivery.'],
  ['Scheduled learning and communication', 'Organize scheduled classes, prerecorded simulated-live sessions and learner communication.'],
] as const;

export default async function LmsProductPage() {
  const host = (await headers()).get('host')?.toLowerCase().split(':')[0];
  if (host !== 'mkety.com' && host !== 'www.mkety.com' && host !== 'localhost' && host !== '127.0.0.1' && host !== 'mkety-public-candidate.dry-glitter-7e16.workers.dev') notFound();

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8">
      <nav className="flex flex-wrap items-center justify-between gap-4 border-b pb-5" aria-label="Mkety LMS">
        <a href="https://mkety.com" className="text-xl font-bold">Mkety LMS</a>
        <div className="flex flex-wrap items-center gap-5 text-sm">
          <a href="#features">Features</a><a href="#pricing">Pricing</a><a href="#faq">FAQ</a><a href="https://mkety.com/contact">Contact</a>
        </div>
      </nav>
      <section className="py-16 sm:py-24">
        <p className="text-sm font-semibold text-muted-foreground">Learning management software</p>
        <h1 className="mt-3 max-w-3xl text-4xl font-bold tracking-tight sm:text-6xl">Your own learning platform. Your own brand.</h1>
        <p className="mt-6 max-w-2xl text-lg text-muted-foreground">Run your academy, training business or employee learning program with Mkety LMS. Manage courses, learners, assessments and educational content from one subscription-based learning platform.</p>
        <a href="https://mkety.com/contact" className="mt-8 inline-flex rounded-lg bg-primary px-5 py-3 font-semibold text-primary-foreground">Request a demo</a>
        <p className="mt-4 text-sm text-muted-foreground">Business subscriptions from $100/month.</p>
      </section>
      <section id="features" className="border-t py-12">
        <h2 className="text-3xl font-bold">Everything you need to manage learning</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {features.map(([title, description]) => <article key={title} className="rounded-xl border p-6"><h3 className="text-lg font-semibold">{title}</h3><p className="mt-3 text-sm leading-relaxed text-muted-foreground">{description}</p></article>)}
        </div>
      </section>
      <section className="border-t py-12">
        <h2 className="text-3xl font-bold">Built for organizations that teach</h2>
        <p className="mt-4 max-w-3xl text-muted-foreground">Independent educators, training academies, coaching businesses and organizations can deliver structured programs under their own brand, from professional courses to employee onboarding.</p>
        <h3 className="mt-8 text-xl font-semibold">How it works</h3>
        <ol className="mt-4 list-decimal space-y-2 pl-5 text-muted-foreground"><li>Choose your Mkety LMS subscription.</li><li>Activate your learning environment and add your branding, courses and learning materials.</li><li>Enroll learners and manage their progress from your administration workspace.</li></ol>
      </section>
      <section id="pricing" className="border-t py-12">
        <h2 className="text-3xl font-bold">Learning management software, from $100/month</h2>
        <div className="mt-6 max-w-xl rounded-xl border p-6">
          <h3 className="text-lg font-semibold">Business</h3><p className="mt-3 text-4xl font-bold">From $100<span className="text-base font-normal">/month</span></p>
          <p className="mt-4 text-muted-foreground">Subscribe to Mkety LMS for course management, learner administration, assessments, certificates and protected learning media. Your subscription includes the learner, course, media and administrator allowances specified in your plan.</p>
          <a href="https://mkety.com/contact" className="mt-6 inline-flex rounded-lg bg-primary px-5 py-3 font-semibold text-primary-foreground">Request a subscription</a>
        </div>
      </section>
      <section id="faq" className="border-t py-12">
        <h2 className="text-3xl font-bold">Frequently asked questions</h2>
        <div className="mt-6 space-y-6">
          <div><h3 className="font-semibold">Can I see Mkety LMS in action?</h3><p className="mt-2 text-muted-foreground"><a className="text-primary underline" href="https://academy.mkety.com">Mkety Academy</a> runs on Mkety LMS. It is a live example of the same learning management software available to subscribers.</p></div>
          <div><h3 className="font-semibold">Can I use my own domain?</h3><p className="mt-2 text-muted-foreground">Yes. Mkety LMS supports organization branding and custom domains, according to your subscription.</p></div>
          <div><h3 className="font-semibold">Can I protect my course videos?</h3><p className="mt-2 text-muted-foreground">Access-controlled media delivery limits playback to authorized learners. It cannot guarantee that content will never be copied or recorded.</p></div>
          <div><h3 className="font-semibold">How do I get started?</h3><p className="mt-2 text-muted-foreground">Request a subscription to Mkety LMS. Once your account is activated, you can configure your branding, publish courses and enroll learners.</p></div>
        </div>
      </section>
      <footer className="flex flex-wrap gap-5 border-t py-6 text-sm text-muted-foreground"><a href="https://mkety.com">A Mkety product</a><a href="https://mkety.com/contact">Contact Mkety</a><a href="https://mkety.com/privacy">Mkety privacy policy</a><a href="https://mkety.com/terms">Mkety terms</a></footer>
    </div>
  );
}
