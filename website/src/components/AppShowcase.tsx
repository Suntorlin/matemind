import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious } from "@/components/ui/carousel";
import { Laptop, Smartphone, ArrowLeftRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { FeatureCard, Section } from "./FeatureCard";

export default function AppShowcase() {
  const { t } = useTranslation();

  const screenshots = [
    { src: "/images/app-create-session.png", key: "startAnywhere" },
    { src: "/images/app-chat-interface.png", key: "seamlessChat" },
    { src: "/images/app-code-view.png", key: "reviewCode" },
    { src: "/images/app-terminal.png", key: "fullTerminal" },
    { src: "/images/app-slash-commands.png", key: "powerfulCommands" },
    { src: "/images/app-session-list.png", key: "manageWorkspaces" },
  ];

  return (
    <Section title={t("showcase.title")}>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        <div className="grid grid-cols-1 gap-4 lg:col-span-4">
          <FeatureCard icon={Laptop} title={t("showcase.localCore.title")} desc={t("showcase.localCore.desc")} />
          <FeatureCard icon={Smartphone} title={t("showcase.remoteControl.title")} desc={t("showcase.remoteControl.desc")} />
          <FeatureCard icon={ArrowLeftRight} title={t("showcase.modeSwitch.title")} desc={t("showcase.modeSwitch.desc")} />
        </div>

        <div className="lg:col-span-8">
          <Carousel
            className="w-full"
            opts={{ align: "start", loop: true }}
          >
            <CarouselContent>
              {screenshots.map((shot) => {
                const title = t(`showcase.screenshots.${shot.key}.title`);
                return (
                  <CarouselItem key={shot.key} className="basis-4/5 sm:basis-1/2">
                    <figure className="s-card flex h-full flex-col gap-3">
                      <img
                        src={shot.src}
                        alt={title}
                        width={946}
                        height={2048}
                        loading="lazy"
                        className="block h-auto w-full rounded-sm bg-fill"
                      />
                      <figcaption className="flex flex-col gap-1">
                        <span className="text-body font-medium">{title}</span>
                        <span className="text-body-sm text-muted-foreground">
                          {t(`showcase.screenshots.${shot.key}.desc`)}
                        </span>
                      </figcaption>
                    </figure>
                  </CarouselItem>
                );
              })}
            </CarouselContent>
            <div className="mt-4 flex justify-end gap-2">
              <CarouselPrevious className="static size-11 translate-x-0 translate-y-0 rounded-full border-0 bg-fill text-foreground shadow-none hover:bg-fill-hover" aria-label={t("carousel.prev")} />
              <CarouselNext className="static size-11 translate-x-0 translate-y-0 rounded-full border-0 bg-fill text-foreground shadow-none hover:bg-fill-hover" aria-label={t("carousel.next")} />
            </div>
          </Carousel>
        </div>
      </div>
    </Section>
  );
}
