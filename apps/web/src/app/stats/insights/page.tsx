import type { Metadata } from "next";
import StatsInsightsClient from "./StatsInsightsClient";
import sql from "@/app/api/utils/sql";
import { getStatsCoverageCounts } from "@/lib/weeklyBenchmark";

export async function generateMetadata(): Promise<Metadata> {
  const counts = await getStatsCoverageCounts(sql);
  const leagueScope =
    counts.leagues > 0 ? `${counts.leagues} global leagues` : "global football leagues";

  return {
    title: "Global Stats Hub Market Insights — Top BTTS & Over 2.5 Teams | FutureBet",
    description: `Discover top statistical football teams and leagues across ${leagueScope} for BTTS, Over 1.5/2.5/3.5 goals, Under lines, clean sheets, and home/away win rates.`,
    alternates: {
      canonical: "https://futurebet.com.ng/stats/insights",
    },
    openGraph: {
      title: "Global Stats Hub Market Insights | FutureBet",
      description: `Rank the strongest BTTS, Over 2.5, clean sheet, and home/away teams across ${leagueScope} with instant betslip integration.`,
      url: "https://futurebet.com.ng/stats/insights",
      siteName: "FutureBet",
      type: "website",
    },
  };
}

export default function StatsInsightsPage() {
  return <StatsInsightsClient />;
}
