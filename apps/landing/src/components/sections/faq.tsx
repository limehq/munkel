import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { DISCUSSIONS_URL } from '@/lib/constants'

const FAQS: { q: string; a: string }[] = [
  {
    q: 'Can anyone else read my messages?',
    a: 'Only the people you share the channel name with. Munkels are end-to-end encrypted, the name doubles as the key, the relay cannot read them, and nothing is stored on the server.',
  },
  {
    q: 'Is Munkel free?',
    a: "Yes, completely. It's free and open source under the MIT license, with no paid tier and no catch.",
  },
  {
    q: 'Do I have to create an account?',
    a: 'Nope. You name a channel, share the name so friends can join, and sign in with GitHub once just for your name and picture. The token is never stored.',
  },
  {
    q: 'Do my messages get saved anywhere?',
    a: "They don't. A munkel shows in the notch for a few seconds and fades, a local history keeps it about a minute, then it's gone. Nothing is stored on the server, and the app sends no telemetry.",
  },
  {
    q: 'Will my Mac warn me when I install it?',
    a: "It won't. Every macOS release is signed and notarized by Apple, so Gatekeeper opens it cleanly. The Mac app is a small native Swift menu-bar app, not Electron, so it stays light.",
  },
  {
    q: 'Will Windows SmartScreen warn me when I install it?',
    a: 'Yes, on first run. Windows builds are currently unsigned while code signing is being set up — click "More info" and then "Run anyway". Every release is built in public CI from this repository with published SHA-256 checksums.',
  },
  {
    q: 'Will friends on older or non-notch Macs miss out?',
    a: 'Not at all. One universal binary covers Apple Silicon and Intel, and without a notch — or on Windows 10/11 — your munkels appear in a tidy floating overlay at the top of your screen.',
  },
  {
    q: 'Does Munkel work with the MacBook Ultra Dynamic Island?',
    a: "The MacBook Ultra is still a rumor, and we'll be honest about that. But munkels already live in the notch, the exact spot a Dynamic Island would take over. The day it ships, your munkels slide out of the island like they always lived there.",
  },
]

const FAQ_LD = JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQS.map((f) => ({
    '@type': 'Question',
    name: f.q,
    acceptedAnswer: { '@type': 'Answer', text: f.a },
  })),
})

export function Faq() {
  return (
    <section id="faq">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: FAQ_LD }} />
      <div className="mx-auto max-w-[1400px] px-8 flex flex-col items-center">
        <div className="text-center max-w-[600px] mb-14">
          <div className="font-mono text-[length:var(--text-xs)] text-brand tracking-[0.06em] uppercase">FAQ</div>
          <h2 className="text-[length:var(--text-4xl)] font-semibold tracking-tight mt-4 text-balance">
            Quick answers.
          </h2>
          <p className="mt-[1.125rem] text-muted-foreground text-[length:var(--text-lg)] leading-relaxed text-pretty">
            The things people ask before downloading.
          </p>
        </div>
        <Accordion type="single" collapsible className="w-full max-w-[760px] flex flex-col gap-3.5">
          {FAQS.map((item, i) => (
            <AccordionItem key={i} value={`item-${i}`}>
              <AccordionTrigger>{item.q}</AccordionTrigger>
              <AccordionContent>{item.a}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
        <div className="mt-11 text-center text-[length:var(--text-sm)] text-muted-foreground">
          Still curious?{' '}
          <a
            href={DISCUSSIONS_URL}
            className="text-foreground underline underline-offset-[3px] decoration-[var(--border)] hover:decoration-[var(--foreground)]"
          >
            Start a discussion on GitHub.
          </a>
        </div>
      </div>
    </section>
  )
}
