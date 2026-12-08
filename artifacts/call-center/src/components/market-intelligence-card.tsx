import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Banknote, CalendarClock, ExternalLink, Landmark, Scale, ShieldCheck } from "lucide-react";

type Role = "realtor" | "mortgage" | "lawyer" | "other";

type FeedItem = {
  title: string;
  link: string;
  publishedAt: string | null;
  description: string;
};

type MarketIntelligence = {
  source: {
    name: string;
    policyRateUrl: string;
  };
  rate: {
    value: number | null;
    effectiveDate: string | null;
    previousValue: number | null;
    changeBps: number | null;
  };
  latestDecision: (FeedItem & { direction: "hike" | "cut" | "hold" | "unknown" }) | null;
  nextDecision: FeedItem | null;
  generatedAt: string;
};

function normalizeRole(industry?: string | null): Role {
  const value = String(industry ?? "").toLowerCase();
  if (/real estate|realtor|brokerage|property/.test(value)) return "realtor";
  if (/mortgage|lending|loan|broker/.test(value)) return "mortgage";
  if (/law|lawyer|legal|attorney|notary/.test(value)) return "lawyer";
  return "other";
}

function roleCopy(role: Role, direction: MarketIntelligence["latestDecision"] extends infer T ? any : never) {
  const isHike = direction === "hike";
  const isCut = direction === "cut";

  if (role === "mortgage") {
    return {
      eyebrow: "Mortgage Rate Watch",
      title: "What this means for borrowers",
      icon: Banknote,
      bullets: [
        isHike ? "Prime-linked variable mortgages and HELOCs can become more expensive after lenders adjust prime." : isCut ? "Prime-linked variable mortgages and HELOCs can become cheaper after lenders adjust prime." : "Prime-linked variable mortgages and HELOCs are most sensitive to policy-rate changes.",
        "Fixed mortgage rates do not move one-for-one with the Bank of Canada rate; Government of Canada bond yields and lender spreads matter.",
        "This is a good trigger for a pre-approval, renewal or refinance review rather than a prediction of an exact retail mortgage rate.",
      ],
    };
  }

  if (role === "lawyer") {
    return {
      eyebrow: "Closing & Financing Watch",
      title: "What this means for real estate transactions",
      icon: Scale,
      bullets: [
        isHike ? "Higher borrowing costs can pressure affordability and increase financing-condition risk before closing." : isCut ? "Lower borrowing costs can improve affordability and may support more purchase and refinance activity." : "A hold avoids an immediate policy-rate shock, but financing conditions can still move with markets.",
        "Rate changes can affect refinance, renewal and purchase volumes, which can change real-estate transaction activity.",
        "The profile should present this as market information, not legal or financing advice.",
      ],
    };
  }

  return {
    eyebrow: "Housing Market Rate Watch",
    title: "What this means for buyers and sellers",
    icon: Landmark,
    bullets: [
      isHike ? "Higher rates generally reduce purchasing power and can cool buyer demand." : isCut ? "Lower rates generally improve borrowing affordability and can support buyer demand." : "A hold means no immediate change to the policy rate, but buyer expectations can still shift.",
      "Housing demand usually reacts faster to interest-rate changes than housing supply.",
      "Pricing, inventory and local conditions still matter, so the rate update should sit beside local monthly market statistics—not replace them.",
    ],
  };
}

async function loadMarketIntelligence(): Promise<MarketIntelligence> {
  const response = await fetch("/api/market-intelligence/boc", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error("Unable to load Bank of Canada update");
  return response.json();
}

function formatDate(value?: string | null) {
  if (!value) return "Date pending";
  return new Date(value).toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" });
}

export default function MarketIntelligenceCard({ industry }: { industry?: string | null }) {
  const role = normalizeRole(industry);
  const query = useQuery({
    queryKey: ["market-intelligence", "boc"],
    queryFn: loadMarketIntelligence,
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
  });

  if (role === "other") return null;
  if (query.isLoading) return <div className="h-48 animate-pulse rounded-3xl border border-border bg-card/60" />;
  if (!query.data) return null;

  const data = query.data;
  const direction = data.latestDecision?.direction ?? "unknown";
  const copy = roleCopy(role, direction);
  const RoleIcon = copy.icon;
  const DirectionIcon = direction === "hike" ? ArrowUpRight : direction === "cut" ? ArrowDownRight : ArrowRight;
  const directionLabel = direction === "hike" ? "Rate increased" : direction === "cut" ? "Rate decreased" : direction === "hold" ? "Rate held" : "Latest decision";

  return (
    <section className="overflow-hidden rounded-3xl border border-amber-400/20 bg-gradient-to-br from-[#101827] via-[#0b1323] to-[#07101d] text-white shadow-xl">
      <div className="grid gap-0 xl:grid-cols-[0.78fr_1.22fr]">
        <div className="relative overflow-hidden border-b border-white/10 p-6 sm:p-7 xl:border-b-0 xl:border-r">
          <div className="absolute -right-16 -top-16 h-44 w-44 rounded-full bg-amber-300/10 blur-3xl" />
          <div className="relative">
            <div className="flex items-center gap-2 text-xs font-black uppercase tracking-[0.16em] text-amber-300">
              <ShieldCheck className="h-4 w-4" /> Official Bank of Canada data
            </div>
            <div className="mt-6 flex items-end gap-3">
              <div className="text-5xl font-black tracking-tight sm:text-6xl">{data.rate.value != null ? `${data.rate.value.toFixed(2)}%` : "—"}</div>
              <div className="pb-1 text-sm text-slate-300">policy rate</div>
            </div>
            <div className="mt-3 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-bold">
              <DirectionIcon className="h-4 w-4 text-amber-300" />
              {directionLabel}
              {data.rate.changeBps != null && data.rate.changeBps !== 0 ? ` · ${data.rate.changeBps > 0 ? "+" : ""}${data.rate.changeBps} bps` : ""}
            </div>
            <p className="mt-5 text-sm leading-6 text-slate-300">
              Effective data point: <span className="font-semibold text-white">{formatDate(data.rate.effectiveDate)}</span>
            </p>
            {data.nextDecision && (
              <div className="mt-5 rounded-2xl border border-white/10 bg-white/[0.04] p-4">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-sky-300"><CalendarClock className="h-4 w-4" /> Next announcement</div>
                <p className="mt-2 text-sm font-semibold">{formatDate(data.nextDecision.publishedAt)}</p>
                <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-400">{data.nextDecision.title}</p>
              </div>
            )}
          </div>
        </div>

        <div className="p-6 sm:p-7">
          <div className="flex items-start gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-300/10 text-amber-300"><RoleIcon className="h-5 w-5" /></div>
            <div>
              <p className="text-xs font-black uppercase tracking-[0.16em] text-amber-300">{copy.eyebrow}</p>
              <h2 className="mt-1 text-xl font-black sm:text-2xl">{copy.title}</h2>
            </div>
          </div>

          <div className="mt-5 space-y-3">
            {copy.bullets.map((bullet) => (
              <div key={bullet} className="flex gap-3 rounded-2xl border border-white/8 bg-white/[0.035] p-3.5">
                <div className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300" />
                <p className="text-sm leading-6 text-slate-200">{bullet}</p>
              </div>
            ))}
          </div>

          {data.latestDecision && (
            <a href={data.latestDecision.link} target="_blank" rel="noreferrer" className="mt-5 flex items-center justify-between gap-4 rounded-2xl border border-amber-300/20 bg-amber-300/[0.06] px-4 py-3 hover:bg-amber-300/[0.1]">
              <div className="min-w-0">
                <p className="text-[11px] font-black uppercase tracking-wide text-amber-300">Latest official decision</p>
                <p className="mt-1 truncate text-sm font-semibold">{data.latestDecision.title}</p>
              </div>
              <ExternalLink className="h-4 w-4 shrink-0 text-amber-300" />
            </a>
          )}

          <div className="mt-4 flex items-center justify-between gap-3 text-[11px] text-slate-500">
            <span>Source: Bank of Canada</span>
            <a href={data.source.policyRateUrl} target="_blank" rel="noreferrer" className="font-bold text-slate-300 hover:text-white">View source</a>
          </div>
        </div>
      </div>
    </section>
  );
}
