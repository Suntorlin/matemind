import { useTranslation } from "react-i18next";

export function LanguageToggle() {
  const { i18n, t } = useTranslation();
  const isZh = i18n.language.startsWith("zh");

  return (
    <button
      type="button"
      onClick={() => i18n.changeLanguage(isZh ? "en" : "zh")}
      aria-label={t("nav.language")}
      lang={isZh ? "en" : "zh"}
      className="s-icon-btn text-body-sm font-medium"
    >
      {isZh ? "EN" : "中"}
    </button>
  );
}
