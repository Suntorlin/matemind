import Layout from "@/components/Layout";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";

export default function NotFound() {
  const { t } = useTranslation();

  return (
    <Layout>
      <section className="py-16">
        <div className="container">
          <div className="s-card mx-auto flex max-w-lg flex-col items-center gap-6 text-center">
            <div className="flex flex-col gap-2">
              <p className="text-display text-muted-foreground">404</p>
              <h1 className="text-title-2">{t("notFound.title")}</h1>
            </div>
            <Link href="/" className="s-btn s-btn--primary">
              {t("notFound.home")}
            </Link>
          </div>
        </div>
      </section>
    </Layout>
  );
}
