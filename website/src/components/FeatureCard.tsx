import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/** One card structure for every feature, step and highlight: icon · title · one line of detail. */
export function FeatureCard({ icon: Icon, title, desc }: { icon: LucideIcon; title: string; desc: string }) {
  return (
    <div className="s-card flex flex-col gap-3">
      <span aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-full bg-fill text-foreground">
        <Icon className="h-5 w-5" />
      </span>
      <div className="flex flex-col gap-1">
        <h3 className="text-body font-medium">{title}</h3>
        <p className="text-body-sm text-muted-foreground">{desc}</p>
      </div>
    </div>
  );
}

/** Page section: title on keyline 1, content below. No eyebrow, no lead paragraph. */
export function Section({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="py-16">
      <div className="container">
        <h2 className="mb-6 text-title-1">{title}</h2>
        {children}
      </div>
    </section>
  );
}
