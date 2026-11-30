import type { Metadata } from "next";
import StatsHubClient from "./StatsHubClient";
import { getStatsCoverageCounts } from "@/lib/weeklyBenchmark";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const counts = process.env.DATABASE_URL
    ? await getStatsCoverageCounts((await import("@/app/api/utils/sql")).default)
    : { countries: 0, leagues: 0, teams: 0 };
  const coverageLabel =
    counts.leagues > 0 && counts.teams > 0
      ? `${counts.leagues} Global Leagues & ${counts.teams.toLocaleString()} Teams`
      : "Global Leagues & Teams";
  const coverageShort =
    counts.leagues > 0 ? `${counts.leagues} global leagues` : "global football leagues";

  return {
    title: `Football Stats Hub — ${coverageLabel} | FutureBet`,
    description: `Explore full-season football betting analytics across ${coverageShort} on FutureBet: BTTS rates, Over/Under 1.5/2.5/3.5 percentages, clean sheets, and home/away form.`,
    alternates: {
      canonical: "https://futurebet.com.ng/stats",
    },
    openGraph: {
      title: `Football Stats Hub — ${coverageLabel} | FutureBet`,
      description:
        "Browse quantitative football league tables, BTTS rates, goal averages, and team trends across world football.",
      url: "https://futurebet.com.ng/stats",
      siteName: "FutureBet",
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title: "Football Stats Hub | FutureBet",
      description: `Full-season BTTS, Over/Under 2.5, clean sheet, and form analytics across ${coverageShort}.`,
    },
  };
}

export default function StatsHubPage() {
  return <StatsHubClient />;
}
