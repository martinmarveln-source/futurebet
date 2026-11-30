// @ts-nocheck
import React, { useState } from "react";
import StatsCards from "@/components/Dashboard/StatsCards";
import { ExploreSearchBar } from "@/components/Dashboard/ExploreSearchBar";
import { ExploreFilters } from "@/components/Dashboard/ExploreFilters";
import SocialLinks from "@/components/Dashboard/SocialLinks";
import MatchesList from "@/components/Dashboard/MatchesList";
import { cn } from "@/utils/matchUtils";

export function ExploreTab({
  matchesData,
  finalExploreMatches,
  darkMode,
  exploreQuery,
  setExploreQuery,
  displayQuery,
  shownCount,
  baseCount,
  isPro,
  strengthOnly,
  setStrengthOnly,
  ratingBand,
  setRatingBand,
  oddsMode,
  setOddsMode,
  oddsFilter,
  setOddsFilter,
  matchesLoading,
  refetch,
  chanceThreshold,
  setChanceThreshold,
  ratingThreshold,
  setRatingThreshold,
  hasFilterAccess,
  filterPanelProps,
  sortBy,
  setSortBy,
  matchesError,
  selectedDate,
  hasKickoffPassed,
  activeMarket,
  setActiveMarket,
  evOnly,
  setEvOnly,
}) {
  
  return (
    // FIX 1: Wrap in a div instead of a fragment.
    // This gives the browser a stable DOM node to track during re-renders.
    <div className="relative w-full overflow-visible">
      <StatsCards
        matchesData={matchesData}
        filteredMatches={finalExploreMatches}
        darkMode={darkMode}
        evOnly={evOnly}
        setEvOnly={setEvOnly}
      />

      <div
        className={cn(
          "rounded-[24px] border mb-6 flex flex-col transition-all duration-300 relative",
          darkMode ? "bg-[#0b1120] border-white/10" : "bg-white border-gray-200"
        )}
      >
        <ExploreSearchBar
          exploreQuery={exploreQuery}
          setExploreQuery={setExploreQuery}
          displayQuery={displayQuery}
          shownCount={shownCount}
          baseCount={baseCount}
          darkMode={darkMode}
          noBorder={true}
        />
        <div className={cn("h-px w-full", darkMode ? "bg-white/10" : "bg-gray-200")} />
        <ExploreFilters
          isPro={isPro}
          strengthOnly={strengthOnly}
          setStrengthOnly={setStrengthOnly}
          ratingBand={ratingBand}
          setRatingBand={setRatingBand}
          oddsMode={oddsMode}
          setOddsMode={setOddsMode}
          oddsFilter={oddsFilter}
          setOddsFilter={setOddsFilter}
          matchesLoading={matchesLoading}
          refetch={refetch}
          chanceThreshold={chanceThreshold}
          setChanceThreshold={setChanceThreshold}
          ratingThreshold={ratingThreshold}
          setRatingThreshold={setRatingThreshold}
          darkMode={darkMode}
          hasFilterAccess={hasFilterAccess}
          filterPanelProps={filterPanelProps}
          sortBy={sortBy}
          setSortBy={setSortBy}
          noBorder={true}
          activeMarket={activeMarket}
          setActiveMarket={setActiveMarket}
        />
      </div>

      <MatchesList
        matchesLoading={matchesLoading}
        matchesError={matchesError}
        filteredMatches={finalExploreMatches}
        matchesData={matchesData}
        selectedDate={selectedDate}
        darkMode={darkMode}
        hasKickoffPassed={hasKickoffPassed}
        sortBy={sortBy}
        isPro={isPro}
        activeMarket={activeMarket}
        onRetry={refetch}
      />

      <div className="mt-8">
        <SocialLinks darkMode={darkMode} />
      </div>
    </div>
  );
}
