import Layout from "@/components/Layout";
import AppShowcase from "@/components/AppShowcase";
import { FeatureCard, Section } from "@/components/FeatureCard";
import { Check, Copy, Laptop, Lock, MessageSquare, Smartphone, Zap, ShieldAlert, Terminal, Coffee, Mountain, Footprints } from "lucide-react";
import { useState } from "react";
import { motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { SEO } from "@/components/SEO";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

function CommandLine({ command, id, copied, onCopy }: { command: string; id: string; copied: string; onCopy: (text: string, key: string) => void }) {
  const { t } = useTranslation();
  const done = copied === id;
  return (
    <div className="flex items-center justify-between gap-3 rounded-md bg-fill py-0 pl-4 pr-0 font-mono text-body-sm">
      <code>{command}</code>
      <button
        type="button"
        className="s-icon-btn text-muted-foreground"
        onClick={() => onCopy(command, id)}
        aria-label={done ? t("installation.copied") : t("installation.copy")}
        title={done ? t("installation.copied") : t("installation.copy")}
      >
        {done ? <Check className="h-5 w-5" aria-hidden="true" /> : <Copy className="h-5 w-5" aria-hidden="true" />}
      </button>
    </div>
  );
}

export default function Home() {
  const [copied, setCopied] = useState("");
  const { t } = useTranslation();

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(""), 2000);
  };

  return (
    <Layout>
      <SEO />
      {/* Hero — one title, one primary action; the screenshot explains the rest */}
      <section className="pt-12 pb-16 md:pt-16">
        <div className="container">
          <div className="max-w-2xl">
            <h1 className="text-display">
              {t("hero.title")}
              <span className="block text-muted-foreground">{t("hero.titleSub")}</span>
            </h1>
            <div className="mt-8">
              <a href="/docs/" className="s-btn s-btn--primary">
                {t("hero.startBtn")}
              </a>
            </div>
          </div>

          <motion.div
            className="mt-12 overflow-hidden rounded-xl shadow-card"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: EASE_OUT }}
          >
            <img
              src="/images/hero-illustration.webp"
              alt={t("hero.imageAlt")}
              width={2752}
              height={1536}
              className="block h-auto w-full"
            />
          </motion.div>
        </div>
      </section>

      <AppShowcase />

      <Section title={t("lifestyle.title")}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <FeatureCard icon={Mountain} title={t("lifestyle.cards.explore.title")} desc={t("lifestyle.cards.explore.desc")} />
          <FeatureCard icon={Coffee} title={t("lifestyle.cards.sip.title")} desc={t("lifestyle.cards.sip.desc")} />
          <FeatureCard icon={Footprints} title={t("lifestyle.cards.walk.title")} desc={t("lifestyle.cards.walk.desc")} />
        </div>
      </Section>

      <Section id="features" title={t("features.title")}>
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <div className="overflow-hidden rounded-xl shadow-card">
            <img src="/images/multi-agent.webp" alt="" width={2752} height={1536} className="block h-auto w-full" />
          </div>
          <div className="grid grid-cols-1 gap-4">
            <FeatureCard icon={MessageSquare} title={t("features.telegram.title")} desc={t("features.telegram.desc")} />
            <FeatureCard icon={ShieldAlert} title={t("features.yolo.title")} desc={t("features.yolo.desc")} />
            <FeatureCard icon={Terminal} title={t("features.terminal.title")} desc={t("features.terminal.desc")} />
          </div>
        </div>
      </Section>

      <Section id="how-it-works" title={t("howItWorks.title")}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <FeatureCard icon={Laptop} title={t("howItWorks.step1.title")} desc={t("howItWorks.step1.desc")} />
          <FeatureCard icon={Smartphone} title={t("howItWorks.step2.title")} desc={t("howItWorks.step2.desc")} />
          <FeatureCard icon={Zap} title={t("howItWorks.step3.title")} desc={t("howItWorks.step3.desc")} />
        </div>
      </Section>

      <Section id="installation" title={t("installation.title")}>
        <div className="s-card max-w-3xl">
          <ol className="flex flex-col gap-6">
            <li className="flex flex-col gap-2">
              <h3 className="text-body-sm font-medium">{t("installation.npm.step1")}</h3>
              <CommandLine command="npx matemind hub --relay" id="hub" copied={copied} onCopy={copyToClipboard} />
            </li>
            <li className="flex flex-col gap-2">
              <h3 className="text-body-sm font-medium">{t("installation.npm.step2")}</h3>
              <CommandLine command="npx matemind" id="session" copied={copied} onCopy={copyToClipboard} />
            </li>
            <li className="flex flex-col gap-2">
              <h3 className="text-body-sm font-medium">{t("installation.npm.step3")}</h3>
              <p className="text-body-sm text-muted-foreground">{t("installation.npm.step3Hint")}</p>
            </li>
          </ol>
        </div>
        <p className="mt-4 flex items-center gap-2 text-footnote text-muted-foreground">
          <Lock className="h-4 w-4" aria-hidden="true" />
          {t("installation.e2ee")}
        </p>
      </Section>

      {/* Closing call to action — its own screen, one primary */}
      <section className="py-16">
        <div className="container">
          <div className="s-card flex flex-col items-start gap-6 md:flex-row md:items-center md:justify-between">
            <h2 className="text-title-1">{t("cta.title")}</h2>
            <a href="/docs/" className="s-btn s-btn--primary">
              {t("cta.btn")}
            </a>
          </div>
        </div>
      </section>
    </Layout>
  );
}
