import { Github, Menu, X } from "lucide-react";
import { useState } from "react";
import { Link } from "wouter";
import { LanguageToggle } from "./LanguageToggle";
import { useTranslation } from "react-i18next";

export const GITHUB_URL = "https://github.com/Suntorlin/matemind"; // public-safety: allow

function Logo() {
  return (
    <span className="flex items-center gap-2">
      <span
        aria-hidden="true"
        className="grid h-8 w-8 place-items-center rounded-sm bg-primary text-callout font-medium text-primary-foreground"
      >
        M
      </span>
      <span className="text-body font-medium">Matemind</span>
    </span>
  );
}

export default function Layout({ children }: { children: React.ReactNode }) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const { t } = useTranslation();

  return (
    <div className="min-h-screen flex flex-col bg-background">
      {/* Header — functional glass layer: canvas 90% + blur 40, content fades under the bottom edge */}
      <header className="s-glass-bar sticky top-0 z-50 w-full">
        <div className="container flex h-16 items-center justify-between">
          <Link href="/" className="flex min-h-11 items-center rounded-sm" aria-label="Matemind">
            <Logo />
          </Link>

          {/* Desktop nav */}
          <nav className="hidden md:flex items-center gap-2">
            <LanguageToggle />
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              aria-label={t("nav.github")}
              title={t("nav.github")}
              className="s-icon-btn"
            >
              <Github className="h-5 w-5" aria-hidden="true" />
            </a>
            <a href="/docs/" className="s-btn s-btn--secondary ml-2">
              {t("nav.getStarted")}
            </a>
          </nav>

          {/* Mobile */}
          <div className="flex items-center gap-1 md:hidden">
            <LanguageToggle />
            <button
              type="button"
              className="s-icon-btn"
              onClick={() => setIsMenuOpen(!isMenuOpen)}
              aria-label={isMenuOpen ? t("nav.closeMenu") : t("nav.menu")}
              aria-expanded={isMenuOpen}
              aria-controls="mobile-menu"
            >
              {isMenuOpen ? <X className="h-6 w-6" aria-hidden="true" /> : <Menu className="h-6 w-6" aria-hidden="true" />}
            </button>
          </div>
        </div>

        {/* Mobile menu */}
        {isMenuOpen && (
          <nav id="mobile-menu" className="container md:hidden pb-4">
            <div className="flex flex-col gap-2">
              <a href="/docs/" className="s-btn s-btn--secondary w-full">
                {t("nav.getStarted")}
              </a>
              <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="s-btn s-btn--ghost w-full">
                <Github className="h-5 w-5" aria-hidden="true" /> {t("nav.viewOnGithub")}
              </a>
            </div>
          </nav>
        )}
      </header>

      <main className="flex-1">{children}</main>

      {/* Footer */}
      <footer className="border-t border-border py-12">
        <div className="container">
          <div className="grid grid-cols-1 gap-8 md:grid-cols-4">
            <div className="md:col-span-2">
              <div className="mb-4">
                <Logo />
              </div>
              <p
                className="max-w-xs text-body-sm text-muted-foreground"
                dangerouslySetInnerHTML={{ __html: t("footer.desc") }}
              />
            </div>

            <div>
              <h3 className="mb-2 text-body-sm font-medium">{t("footer.product")}</h3>
              <ul className="text-body-sm text-muted-foreground">
                <li><a href="#features" className="inline-flex min-h-11 min-w-11 items-center hover:text-foreground">{t("nav.features")}</a></li>
                <li><a href="#how-it-works" className="inline-flex min-h-11 min-w-11 items-center hover:text-foreground">{t("nav.howItWorks")}</a></li>
                <li><a href="#installation" className="inline-flex min-h-11 min-w-11 items-center hover:text-foreground">{t("nav.installation")}</a></li>
              </ul>
            </div>

            <div>
              <h3 className="mb-2 text-body-sm font-medium">{t("footer.community")}</h3>
              <ul className="text-body-sm text-muted-foreground">
                <li><a href={GITHUB_URL} target="_blank" rel="noreferrer" className="inline-flex min-h-11 min-w-11 items-center hover:text-foreground">GitHub</a></li>
                <li><a href={`${GITHUB_URL}/issues`} target="_blank" rel="noreferrer" className="inline-flex min-h-11 min-w-11 items-center hover:text-foreground">Issues</a></li>
                <li><a href="/docs/" className="inline-flex min-h-11 min-w-11 items-center hover:text-foreground">Docs</a></li>
              </ul>
            </div>
          </div>

          <div className="mt-12 flex flex-col gap-4 border-t border-border pt-8 text-footnote text-muted-foreground md:flex-row md:items-center md:justify-between">
            <p>{t("footer.copyright", { year: new Date().getFullYear() })}</p>
            <p dangerouslySetInnerHTML={{ __html: t("footer.designedWith") }} />
          </div>
        </div>
      </footer>
    </div>
  );
}
